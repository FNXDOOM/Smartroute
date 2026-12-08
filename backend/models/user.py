from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from database import Base

if TYPE_CHECKING:
    from models.notification import Notification
    from models.ride_request import RideRequest


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    email: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=False)
    phone: Mapped[str | None] = mapped_column(String, default="")
    password_hash: Mapped[str] = mapped_column(String, nullable=False)
    clerk_user_id: Mapped[str | None] = mapped_column(
        String, unique=True, index=True, nullable=True
    )
    role: Mapped[str] = mapped_column(
        String, default="passenger", nullable=False
    )  # passenger | driver | admin
    driver_status: Mapped[str] = mapped_column(
        String, default="active", nullable=False
    )  # active | pending_verification | suspended
    driver_last_seen_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    ride_requests: Mapped[list["RideRequest"]] = relationship(
        "RideRequest", back_populates="user"
    )
    notifications: Mapped[list["Notification"]] = relationship(
        "Notification", back_populates="user", cascade="all, delete-orphan"
    )
