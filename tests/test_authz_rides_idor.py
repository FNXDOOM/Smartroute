"""Regression tests for cross-tenant ride mutation.

`PATCH /rides/{ride_id}/status` authorized a driver only when the ride resolved to
a serving vehicle. A freshly requested ride has `virtual_stop_id = None`, so
`_vehicle_serving_ride` returns None and the ownership check was skipped entirely
-- any active driver could mutate any other user's ride. Routers are called
directly with a real session, per repo convention.
"""

import sys
from pathlib import Path

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from database import SessionLocal
from models.ride_request import RideRequest
from models.user import User
from routers.rides import list_ride_requests, update_ride_request_status
from schemas.ride_request import RideRequestStatusUpdate
from utils.ride_scope import LIVE_MODE
from utils.ride_states import (
    RIDE_CANCELLED,
    RIDE_COMPLETED,
    RIDE_IN_PROGRESS,
    RIDE_PENDING,
)

RIDER_EMAIL = "idor_rider@example.com"
ATTACKER_DRIVER_EMAIL = "idor_attacker_driver@example.com"


def _user(db, email, role="passenger"):
    user = db.query(User).filter(User.email == email).first()
    if user:
        user.role = role
        user.driver_status = "active"
        db.commit()
        db.refresh(user)
        return user
    user = User(
        clerk_user_id=f"idor_{email}",
        email=email,
        name="IDOR Tester",
        password_hash="test_hash",
        role=role,
        driver_status="active" if role == "driver" else "pending",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _ride(db, user, status=RIDE_PENDING, is_shared=True):
    """A freshly requested ride: no virtual_stop_id, no route, no serving vehicle."""
    ride = RideRequest(
        user_id=user.id,
        pickup_lat=12.9716,
        pickup_lng=77.5946,
        dest_lat=12.9352,
        dest_lng=77.6245,
        status=status,
        mode=LIVE_MODE,
        is_shared=is_shared,
        virtual_stop_id=None,
    )
    db.add(ride)
    db.commit()
    db.refresh(ride)
    return ride


@pytest.fixture
def session():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.rollback()
        db.close()


def test_unrelated_driver_cannot_cancel_another_users_ride(session):
    """A driver with no assignment must not cancel a passenger's pending ride."""
    rider = _user(session, RIDER_EMAIL, role="passenger")
    attacker = _user(session, ATTACKER_DRIVER_EMAIL, role="driver")
    ride = _ride(session, rider, status=RIDE_PENDING, is_shared=True)

    with pytest.raises(HTTPException) as excinfo:
        update_ride_request_status(
            ride_id=ride.id,
            status_update=RideRequestStatusUpdate(status=RIDE_CANCELLED),
            db=session,
            current_user=attacker,
        )

    assert excinfo.value.status_code == 403
    session.refresh(ride)
    assert ride.status == RIDE_PENDING, "ride was mutated by an unrelated driver"


def test_unrelated_driver_cannot_brick_another_users_private_ride(session):
    """Setting a private ride in_progress then completed leaves the owner unable to cancel."""
    rider = _user(session, RIDER_EMAIL, role="passenger")
    attacker = _user(session, ATTACKER_DRIVER_EMAIL, role="driver")
    ride = _ride(session, rider, status=RIDE_PENDING, is_shared=False)

    for target in (RIDE_IN_PROGRESS, RIDE_COMPLETED):
        with pytest.raises(HTTPException) as excinfo:
            update_ride_request_status(
                ride_id=ride.id,
                status_update=RideRequestStatusUpdate(status=target),
                db=session,
                current_user=attacker,
            )
        assert excinfo.value.status_code == 403, f"unrelated driver reached {target}"

    session.refresh(ride)
    assert ride.status == RIDE_PENDING


def test_driver_listing_does_not_leak_other_users_private_rides(session):
    """A private ride has no dispatch reason to be visible to an unrelated driver."""
    rider = _user(session, RIDER_EMAIL, role="passenger")
    attacker = _user(session, ATTACKER_DRIVER_EMAIL, role="driver")
    private_ride = _ride(session, rider, status=RIDE_PENDING, is_shared=False)

    visible = list_ride_requests(
        ride_status=None,
        mode=LIVE_MODE,
        demo_run_id=None,
        h3_index=None,
        limit=500,
        offset=0,
        db=session,
        current_user=attacker,
    )

    leaked = [r for r in visible if r.id == private_ride.id]
    assert not leaked, (
        f"driver listing leaked another user's private ride {private_ride.id} "
        f"(user_id={private_ride.user_id}, pickup={private_ride.pickup_lat},{private_ride.pickup_lng})"
    )
