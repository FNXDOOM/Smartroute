from datetime import datetime
from typing import TYPE_CHECKING

from geoalchemy2.elements import WKBElement
from sqlalchemy import DateTime, Float, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from database import Base, PortableGeometry

if TYPE_CHECKING:
    from models.ride_request import RideRequest


class VirtualStop(Base):
    __tablename__ = "virtual_stops"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    cluster_id: Mapped[int] = mapped_column(Integer, nullable=False)
    mode: Mapped[str] = mapped_column(
        "ride_mode", String, default="live", nullable=False, index=True
    )  # live | presentation_demo
    demo_run_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    h3_index: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)
    snapped_node_id: Mapped[str | None] = mapped_column(String, nullable=True)
    passenger_count: Mapped[int | None] = mapped_column(Integer, default=0)
    coordinates: Mapped[str | WKBElement | None] = mapped_column(
        PortableGeometry, nullable=True
    )
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    ride_requests: Mapped[list["RideRequest"]] = relationship(
        "RideRequest", back_populates="virtual_stop"
    )
