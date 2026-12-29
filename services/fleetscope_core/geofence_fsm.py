# Python | geofence_fsm.py | one instance per device and zone
from enum import StrEnum

from .geo import signed_boundary_m


class State(StrEnum):
    OUTSIDE = "OUTSIDE"
    ENTER_PENDING = "ENTER_PENDING"
    INSIDE = "INSIDE"
    EXIT_PENDING = "EXIT_PENDING"


class GeofenceFSM:
    def __init__(self, ring, confirm_ticks=2, hysteresis_m=5.0):
        if not isinstance(confirm_ticks, int) or confirm_ticks < 1 or hysteresis_m < 0:
            raise ValueError("invalid hysteresis or confirmation period")
        self.ring = tuple(ring)
        self.confirm_ticks = confirm_ticks
        self.hysteresis_m = hysteresis_m
        self.state = State.OUTSIDE
        self.ticks = 0

    @property
    def inside(self):
        return self.state in (State.INSIDE, State.EXIT_PENDING)

    def update(self, lat, lon):
        d = signed_boundary_m(lat, lon, self.ring)
        leaving = self.inside
        candidate = d < -self.hysteresis_m if leaving else d >= self.hysteresis_m
        if not candidate:
            self.ticks = 0
            self.state = State.INSIDE if leaving else State.OUTSIDE
            return None
        self.ticks += 1
        if self.ticks < self.confirm_ticks:
            self.state = State.EXIT_PENDING if leaving else State.ENTER_PENDING
            return None
        self.ticks = 0
        self.state = State.OUTSIDE if leaving else State.INSIDE
        return "EXIT" if leaving else "ENTER"
