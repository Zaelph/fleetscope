// TypeScript | geofenceFsm.ts | one device and zone
import { signedBoundaryM, type Line } from './geo'
export type State = 'OUTSIDE' | 'ENTER_PENDING' | 'INSIDE' | 'EXIT_PENDING'
export class GeofenceFSM {
  state: State = 'OUTSIDE'
  ticks = 0
  constructor(
    readonly ring: Line,
    readonly confirmTicks = 2,
    readonly hysteresisM = 5,
  ) {
    if (!Number.isInteger(confirmTicks) || confirmTicks < 1 || hysteresisM < 0)
      throw RangeError('Параметры FSM')
  }
  get inside() {
    return this.state === 'INSIDE' || this.state === 'EXIT_PENDING'
  }
  update(lat: number, lon: number) {
    const d = signedBoundaryM(lat, lon, this.ring),
      leaving = this.inside
    if (!(leaving ? d < -this.hysteresisM : d >= this.hysteresisM)) {
      this.ticks = 0
      this.state = leaving ? 'INSIDE' : 'OUTSIDE'
    } else if (++this.ticks < this.confirmTicks) {
      this.state = leaving ? 'EXIT_PENDING' : 'ENTER_PENDING'
    } else {
      this.ticks = 0
      this.state = leaving ? 'OUTSIDE' : 'INSIDE'
      return leaving ? 'EXIT' : 'ENTER'
    }
    return null
  }
}
