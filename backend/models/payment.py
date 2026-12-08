"""Payment records for Razorpay checkout — source of truth for payment state."""

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    JSON,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from database import Base


class Payment(Base):
    __tablename__ = "payments"
    # At most one live payment per ride: the create-order race must not open two Razorpay orders.
    __table_args__ = (
        Index(
            "uq_payments_one_active_per_ride",
            "ride_request_id",
            unique=True,
            postgresql_where=text(
                "ride_request_id IS NOT NULL AND status IN ('created', 'pending', 'paid')"
            ),
            sqlite_where=text(
                "ride_request_id IS NOT NULL AND status IN ('created', 'pending', 'paid')"
            ),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    # Owning user; set from the authenticated principal, never from the client.
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=False, index=True
    )
    # Optional ride linkage (ride fare payments).
    ride_request_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("ride_requests.id"), nullable=True, index=True
    )
    # ride_fare | wallet_topup (future wallet feature)
    purpose: Mapped[str] = mapped_column(String, default="ride_fare", nullable=False)
    # Server-computed amount in paise. Never accepted from the client.
    amount: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(String, default="INR", nullable=False)
    # created | pending | paid | failed | refunded (lowercase per project convention)
    status: Mapped[str] = mapped_column(
        String, default="created", nullable=False, index=True
    )
    razorpay_order_id: Mapped[str | None] = mapped_column(
        String, nullable=True, index=True
    )
    razorpay_payment_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # Server-side signature verification result: 0 = unverified, 1 = verified.
    verified: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    failure_reason: Mapped[str | None] = mapped_column(String, nullable=True)
    # Raw Razorpay event payloads (webhooks/callbacks) for diagnostics; Python name differs from the "metadata" column, mirroring Notification.
    razorpay_metadata: Mapped[dict[str, Any] | None] = mapped_column(
        "metadata", JSON, nullable=True
    )
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<Payment id={self.id} user_id={self.user_id} amount={self.amount} "
            f"status={self.status} rzp_order={self.razorpay_order_id}>"
        )
