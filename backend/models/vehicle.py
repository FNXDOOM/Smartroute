from datetime import datetime

from geoalchemy2.elements import WKBElement
from sqlalchemy import DateTime, Float, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from database import Base, PortableGeometry


class Vehicle(Base):
    __tablename__ = "vehicles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    license_plate: Mapped[str] = mapped_column(
        String, unique=True, index=True, nullable=False
    )
    capacity: Mapped[int] = mapped_column(Integer, nullable=False)
    mode: Mapped[str] = mapped_column(
        "ride_mode", String, default="live", nullable=False, index=True
    )  # live | presentation_demo
    status: Mapped[str] = mapped_column(
        String, default="idle", nullable=False
    )  # idle | active | en_route | offline
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lng: Mapped[float | None] = mapped_column(Float, nullable=True)
    assigned_route_id: Mapped[str | None] = mapped_column(String, nullable=True)
    driver_user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True, index=True
    )
    current_location: Mapped[str | WKBElement | None] = mapped_column(
        PortableGeometry, nullable=True
    )
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
