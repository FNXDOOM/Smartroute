"""The coarse ride ladder only advances: terminal rides are never rewritten and no move goes backwards.
utils/ride_states.py documents the invariant; the PATCH endpoint used to accept any vocabulary value
from any state. Routers are called directly with a real session, per repo convention."""

import sys
from pathlib import Path

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from database import SessionLocal
from models.ride_request import RideRequest
from models.user import User
from models.vehicle import Vehicle
from routers.rides import (
    cancel_ride_request,
    get_ride_vehicle,
    list_ride_requests,
    update_ride_request_status,
)
from schemas.ride_request import RideRequestStatusUpdate
from utils.ride_states import (
    RIDE_ASSIGNED,
    RIDE_CANCELLED,
    RIDE_COMPLETED,
    RIDE_IN_PROGRESS,
    RIDE_PENDING,
)

ADMIN_EMAIL = "status_guard_admin@example.com"
DRIVER_EMAIL = "status_guard_driver@example.com"
RIDER_EMAIL = "status_guard_rider@example.com"


def _user(db, email, role="passenger"):
    user = db.query(User).filter(User.email == email).first()
    if user:
        if role == "driver":
            user.driver_status = "active"
            db.commit()
        return user
    user = User(
        clerk_user_id=f"status_guard_{email}",
        email=email,
        name="Status Guard Tester",
        password_hash="test_hash",
        role=role,
        driver_status="active" if role == "driver" else "pending",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _ride(db, user, status):
    ride = RideRequest(
        user_id=user.id,
        pickup_lat=12.9716,
        pickup_lng=77.5946,
        dest_lat=12.9352,
        dest_lng=77.6245,
        status=status,
        is_shared=False,
    )
    db.add(ride)
    db.commit()
    db.refresh(ride)
    return ride


def _patch(db, ride, user, status):
    return update_ride_request_status(
        ride_id=ride.id,
        status_update=RideRequestStatusUpdate(status=status),
        db=db,
        current_user=user,
    )


def _cleanup(db, user_ids):
    db.query(RideRequest).filter(RideRequest.user_id.in_(user_ids)).delete(synchronize_session=False)
    db.commit()


@pytest.mark.parametrize("terminal", [RIDE_COMPLETED, RIDE_CANCELLED])
def test_a_terminal_ride_is_never_rewritten(terminal):
    db = SessionLocal()
    admin = _user(db, ADMIN_EMAIL, role="admin")
    try:
        ride = _ride(db, admin, terminal)
        with pytest.raises(HTTPException) as refused:
            _patch(db, ride, admin, RIDE_PENDING)
        assert refused.value.status_code == 409
        db.refresh(ride)
        assert ride.status == terminal
    finally:
        _cleanup(db, [admin.id])
        db.close()


def test_a_status_move_never_goes_backwards():
    db = SessionLocal()
    admin = _user(db, ADMIN_EMAIL, role="admin")
    try:
        ride = _ride(db, admin, RIDE_IN_PROGRESS)
        with pytest.raises(HTTPException) as refused:
            _patch(db, ride, admin, RIDE_ASSIGNED)
        assert refused.value.status_code == 409
        db.refresh(ride)
        assert ride.status == RIDE_IN_PROGRESS
    finally:
        _cleanup(db, [admin.id])
        db.close()


def test_forward_moves_and_manual_dispatch_still_work():
    db = SessionLocal()
    admin = _user(db, ADMIN_EMAIL, role="admin")
    driver = _user(db, DRIVER_EMAIL, role="driver")
    try:
        ride = _ride(db, admin, RIDE_PENDING)
        _patch(db, ride, admin, RIDE_ASSIGNED)
        db.refresh(ride)
        assert ride.status == RIDE_ASSIGNED

        # A driver cannot complete an unstarted ride.
        private = _ride(db, admin, RIDE_PENDING)
        with pytest.raises(HTTPException) as refused:
            _patch(db, private, driver, RIDE_COMPLETED)
        assert refused.value.status_code == 403
        db.refresh(private)
        assert private.status == RIDE_PENDING
    finally:
        _cleanup(db, [admin.id])
        db.close()


def test_driver_acceptance_binds_vehicle_and_only_driver_advances_ride():
    db = SessionLocal()
    rider = _user(db, RIDER_EMAIL)
    driver = _user(db, DRIVER_EMAIL, role="driver")
    other = _user(db, "status_guard_other_driver@example.com", role="driver")
    vehicle = Vehicle(license_plate="STATUS-TEST-001", capacity=4, mode="live",
                      status="idle", driver_user_id=driver.id)
    db.add(vehicle)
    db.commit()
    try:
        ride = _ride(db, rider, RIDE_PENDING)
        update_ride_request_status(ride.id, RideRequestStatusUpdate(status=RIDE_ASSIGNED, vehicle_id=vehicle.id), db, driver)
        db.refresh(ride)
        assert ride.assigned_vehicle_id == vehicle.id
        assert get_ride_vehicle(ride.id, db, rider).id == vehicle.id
        with pytest.raises(HTTPException) as denied:
            _patch(db, ride, other, "arriving")
        assert denied.value.status_code == 403
        with pytest.raises(HTTPException) as skipped:
            _patch(db, ride, driver, RIDE_COMPLETED)
        assert skipped.value.status_code == 409
        for target in ("arriving", RIDE_IN_PROGRESS, RIDE_COMPLETED):
            _patch(db, ride, driver, target)
        db.refresh(vehicle)
        assert vehicle.status == "idle"
    finally:
        _cleanup(db, [rider.id])
        db.delete(vehicle)
        db.commit()
        db.close()


def test_private_board_keeps_current_trip_and_releases_car_on_passenger_cancel():
    db = SessionLocal()
    rider = _user(db, "board-rider@example.com")
    driver = _user(db, DRIVER_EMAIL, role="driver")
    car = Vehicle(license_plate="BOARD-01", capacity=4, mode="live",
                  status="idle", driver_user_id=driver.id)
    db.add(car)
    db.commit()
    try:
        trip = _ride(db, rider, RIDE_PENDING)
        def board():
            return list_ride_requests(None, "live", None, None, 1, 0, db, driver, include_offers=True)
        offer = board()[0]
        assert offer.id == trip.id and offer.user_id is None
        assert offer.pickup_lat != trip.pickup_lat
        update_ride_request_status(trip.id, RideRequestStatusUpdate(status="assigned", vehicle_id=car.id), db, driver)
        with pytest.raises(HTTPException) as skipped:
            _patch(db, trip, driver, "in_progress")
        assert skipped.value.status_code == 409
        for state in ("arriving", "ready_for_pickup"):
            _patch(db, trip, driver, state)
        _ride(db, rider, RIDE_PENDING)
        assert board()[0].id == trip.id
        cancel_ride_request(trip.id, db, rider)
        db.refresh(car)
        assert car.status == "idle"
    finally:
        _cleanup(db, [rider.id])
        db.delete(car)
        db.commit()
        db.close()


def test_the_owner_can_still_cancel_and_replays_are_no_ops():
    db = SessionLocal()
    rider = _user(db, RIDER_EMAIL)
    admin = _user(db, ADMIN_EMAIL, role="admin")
    try:
        ride = _ride(db, rider, RIDE_PENDING)
        _patch(db, ride, rider, RIDE_CANCELLED)
        db.refresh(ride)
        assert ride.status == RIDE_CANCELLED

        finished = _ride(db, admin, RIDE_COMPLETED)
        _patch(db, finished, admin, RIDE_COMPLETED)
        db.refresh(finished)
        assert finished.status == RIDE_COMPLETED
    finally:
        _cleanup(db, [rider.id, admin.id])
        db.close()


def test_passengers_still_cannot_set_a_non_cancel_status():
    db = SessionLocal()
    rider = _user(db, RIDER_EMAIL)
    try:
        ride = _ride(db, rider, RIDE_PENDING)
        with pytest.raises(HTTPException) as refused:
            _patch(db, ride, rider, RIDE_ASSIGNED)
        assert refused.value.status_code == 403
    finally:
        _cleanup(db, [rider.id])
        db.close()
