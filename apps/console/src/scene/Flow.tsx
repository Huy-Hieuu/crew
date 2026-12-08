import { useFrame } from '@react-three/fiber'
import { useContext, useEffect, useMemo, useRef } from 'react'
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Vector3, type Curve, type Group } from 'three'
import type { Activity } from '../crew/reducer'
import { CHIEF_ID } from '../crew/scenario'
import type { CrewEvent, CrewState } from '../crew/types'
import { activityColor, palette } from '../theme'
import { CHIEF, GATEWAY, pathBetween, peerPath, type Point } from './layout'
import { ReducedMotion } from './motion'

/** A flat strip along a curve: the lane a task travels on. */
function ribbonGeometry(curve: Curve<Vector3>, width: number, segments = 56) {
  const positions: number[] = []
  const indices: number[] = []
  const point = new Vector3()
  const tangent = new Vector3()
  for (let index = 0; index <= segments; index++) {
    const t = index / segments
    curve.getPoint(t, point)
    curve.getTangent(t, tangent)
    const sideX = (-tangent.z * width) / 2
    const sideZ = (tangent.x * width) / 2
    positions.push(point.x + sideX, point.y, point.z + sideZ, point.x - sideX, point.y, point.z - sideZ)
    if (index < segments) {
      const base = index * 2
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  return geometry
}

const LIVE: readonly Activity[] = ['running', 'waiting', 'recovering', 'failed']

export interface Lane {
  id: string
  curve: Curve<Vector3>
  activity: Activity
}

function Ribbon({ curve, activity }: Omit<Lane, 'id'>) {
  const geometry = useMemo(() => ribbonGeometry(curve, 0.42), [curve])
  useEffect(() => () => geometry.dispose(), [geometry])
  const live = LIVE.includes(activity)
  return (
    <mesh geometry={geometry}>
      <meshBasicMaterial
        color={live || activity === 'completed' ? activityColor[activity] : palette.ink}
        transparent
        opacity={live ? 0.62 : activity === 'completed' ? 0.3 : 0.1}
        depthWrite={false}
        side={DoubleSide}
      />
    </mesh>
  )
}

interface Flight {
  curve: Curve<Vector3>
  reverse: boolean
  color: Color
  /** Seconds on the scene clock. */
  start: number
  duration: number
}

const TOKENS = 8

/** Turns an event into the task token that should cross the floor for it, if any. */
function flightsFor(event: CrewEvent, crew: CrewState, stations: Map<string, Point>): Omit<Flight, 'start'>[] {
  const token = (curve: Curve<Vector3>, activity: Activity | 'new', duration: number, reverse = false) => ({
    curve,
    reverse,
    duration,
    color: new Color(activity === 'new' ? palette.white : activityColor[activity]).multiplyScalar(2.6),
  })
  const lane = (botId: string | null | undefined) => {
    const station = botId && botId !== CHIEF_ID ? stations.get(botId) : undefined
    return station ? pathBetween(CHIEF, station) : null
  }
  switch (event.type) {
    case 'bot.created': {
      const curve = lane(event.payload.bot.id)
      return curve ? [token(curve, 'new', 0.9)] : []
    }
    case 'task.state_changed': {
      const task = crew.tasks.find((candidate) => candidate.id === event.taskId)
      const curve = lane(task?.assigneeBotId)
      if (!curve) return []
      if (event.payload.from === 'queued' && event.payload.to === 'running') return [token(curve, 'running', 1.1)]
      if (event.payload.to === 'completed') return [token(curve, 'completed', 1.2, true)]
      return []
    }
    case 'approval.requested':
      return [token(pathBetween(CHIEF, GATEWAY, 0.05), 'waiting', 1.3)]
    case 'peer.task_sent':
      return [token(peerPath, 'running', 2.6)]
    case 'peer.result_received':
      return [token(peerPath, 'completed', 2.6, true)]
    default:
      return []
  }
}

/** The lanes between stations, and the task tokens that travel them as events arrive. */
export function Flow({
  lanes,
  events,
  crew,
  stations,
}: {
  lanes: Lane[]
  events: CrewEvent[]
  crew: CrewState
  stations: Map<string, Point>
}) {
  const reduced = useContext(ReducedMotion)
  const tokens = useRef<Group>(null)
  const flights = useRef<Flight[]>([])
  const seen = useRef(0)
  const now = useRef(0)
  const latest = useRef({ crew, stations })

  useEffect(() => {
    latest.current = { crew, stations }
  }, [crew, stations])

  useEffect(() => {
    // A shorter log means a new Crew started.
    if (events.length < seen.current) flights.current = []
    const fresh = events.slice(Math.min(seen.current, events.length))
    seen.current = events.length
    if (reduced) return
    for (const event of fresh) {
      for (const flight of flightsFor(event, latest.current.crew, latest.current.stations)) {
        flights.current.push({ ...flight, start: now.current })
      }
    }
  }, [events, reduced])

  useFrame(({ clock }) => {
    now.current = clock.elapsedTime
    flights.current = flights.current.filter((flight) => now.current - flight.start < flight.duration)
    tokens.current?.children.forEach((child, index) => {
      const flight = flights.current[index]
      child.visible = Boolean(flight)
      if (!flight) return
      const linear = (now.current - flight.start) / flight.duration
      const eased = linear * linear * (3 - 2 * linear)
      flight.curve.getPoint(flight.reverse ? 1 - eased : eased, child.position)
      child.position.y += 0.42 + Math.sin(linear * Math.PI) * 0.25
      child.rotation.y = now.current * 2.4
      const mesh = child as unknown as { material: { color: Color } }
      mesh.material.color.copy(flight.color)
    })
  })

  return (
    <group>
      {lanes.map((lane) => (
        <Ribbon key={lane.id} curve={lane.curve} activity={lane.activity} />
      ))}
      <group ref={tokens}>
        {Array.from({ length: TOKENS }, (_, index) => (
          <mesh key={index} visible={false} castShadow>
            <boxGeometry args={[0.3, 0.3, 0.3]} />
            <meshBasicMaterial toneMapped={false} />
          </mesh>
        ))}
      </group>
    </group>
  )
}
