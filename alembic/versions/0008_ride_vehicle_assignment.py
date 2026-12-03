"""Persist the vehicle explicitly assigned to a private ride."""

from alembic import op
import sqlalchemy as sa

revision = "0008_ride_vehicle_assignment"
down_revision = "0007_performance_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "assigned_vehicle_id" not in {column["name"] for column in inspector.get_columns("ride_requests")}:
        if bind.dialect.name == "sqlite":
            op.execute("ALTER TABLE ride_requests ADD COLUMN assigned_vehicle_id INTEGER REFERENCES vehicles(id)")
        else:
            op.add_column("ride_requests", sa.Column(
                "assigned_vehicle_id", sa.Integer(),
                sa.ForeignKey("vehicles.id", name="fk_ride_requests_assigned_vehicle"), nullable=True,
            ))
    if "ix_ride_requests_assigned_vehicle_id" not in {index["name"] for index in inspector.get_indexes("ride_requests")}:
        op.create_index("ix_ride_requests_assigned_vehicle_id", "ride_requests", ["assigned_vehicle_id"])


def downgrade() -> None:
    op.drop_index("ix_ride_requests_assigned_vehicle_id", table_name="ride_requests")
    if op.get_bind().dialect.name != "sqlite":
        op.drop_constraint("fk_ride_requests_assigned_vehicle", "ride_requests", type_="foreignkey")
    op.drop_column("ride_requests", "assigned_vehicle_id")
