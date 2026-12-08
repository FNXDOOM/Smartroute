from datetime import datetime, timezone
from typing import TYPE_CHECKING

from geoalchemy2.elements import WKBElement
from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from database import Base, PortableGeometry

if TYPE_CHECKING:
    from models.user import User
    from models.virtual_stop import VirtualStop


class RideRequest(Base):
    __tablename__ = "ride_requests"
    __table_args__ = (
        # Pending/status scans scoped to live or demo mode.
        Index("ix_ride_requests_ride_mode_status", "ride_mode", "status"),
        # Cluster and demand lookups by H3 cell and status.
        Index("ix_ride_requests_h3_index_status", "h3_index", "status"),
        # Pending-ride ordering and demand lookback.
        Index("ix_ride_requests_status_request_time", "status", "request_time"),
        # Cluster and stop membership lookups.
        Index("ix_ride_requests_cluster_id", "cluster_id"),
        Index("ix_ride_requests_virtual_stop_id", "virtual_stop_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=False
    )
    pickup_lat: Mapped[float] = mapped_column(Float, nullable=False)
    pickup_lng: Mapped[float] = mapped_column(Float, nullable=False)
    dest_lat: Mapped[float] = mapped_column(Float, nullable=False)
    dest_lng: Mapped[float] = mapped_column(Float, nullable=False)
    status: Mapped[str] = mapped_column(
        String, default="pending", nullable=False
    )  # pending | clustered | assigned | in_progress | completed | cancelled
    mode: Mapped[str] = mapped_column(
        "ride_mode", String, default="live", nullable=False, index=True
    )  # live | presentation_demo
    # Carpool (True, default) vs private (False). A private ride is never pooled.
    is_shared: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true"), index=True
    )
    # Fine-grained carpool stage (see utils/carpool_status.py); null for private rides and kept in sync with ``status`` so older clients still work.
    carpool_status: Mapped[str | None] = mapped_column(String, nullable=True)
    demo_run_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    h3_index: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    cluster_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    virtual_stop_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("virtual_stops.id"), nullable=True
    )
    assigned_vehicle_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("vehicles.id"), nullable=True, index=True
    )
    pickup_location: Mapped[str | WKBElement | None] = mapped_column(
        PortableGeometry, nullable=True
    )
    destination_location: Mapped[str | WKBElement | None] = mapped_column(
        PortableGeometry, nullable=True
    )
    # Python-side default: per-row timestamps.
    request_time: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
    )
    pickup_label: Mapped[str | None] = mapped_column(String, nullable=True)
    destination_label: Mapped[str | None] = mapped_column(String, nullable=True)
    ride_option_id: Mapped[str | None] = mapped_column(String, nullable=True)
    ride_option_name: Mapped[str | None] = mapped_column(String, nullable=True)
    ride_option_price: Mapped[str | None] = mapped_column(String, nullable=True)

    user: Mapped["User"] = relationship("User", back_populates="ride_requests")
    virtual_stop: Mapped["VirtualStop | None"] = relationship(
        "VirtualStop", back_populates="ride_requests"
    )
