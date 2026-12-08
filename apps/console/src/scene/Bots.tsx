import { Html, useCursor } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { Color, MathUtils, Vector3, type Group, type Mesh, type MeshBasicMaterial } from 'three'
import type { Activity } from '../crew/reducer'
import { hudInsets } from '../hud/metrics'
import { StateIcon } from '../hud/parts'
import type { Status } from '../status'
import { useConsole } from '../store'
import { activityColor, palette } from '../theme'
import { walkerOf } from './crowd'
import type { Point } from './layout'
import { ReducedMotion } from './motion'
import { settle } from './plates'

const FLAT: [number, number, number] = [-Math.PI / 2, 0, 0]
/**
 * Where each visible name plate wants to be, in screen pixels, how far sideways that is from its bot, and how it was last moved.
 * Bots walk, so their plates meet.
 */
const plates = new Map<HTMLElement, { x: number; y: number; slide: number; shift: number; moved: string }>()

/** A plate that moves further than this in one frame has hopped over another one, when their bots passed each other. */
const HOP = 14

/**
 * Moves name plates apart, up or down, so that no two overlap and none goes above `top`, where the top bar is.
 * Run once per frame. The plate of a picked bot keeps its place.
 * A plate cannot slide past another one without covering it, so it hops, and fades in where it lands.
 */
export function settlePlates(reduced: boolean, top: number): void {
  // A bot that is removed, as on a replay, takes its plate off the page. Left in here it would push the others away from an empty place.
  for (const element of plates.keys()) if (!element.isConnected) plates.delete(element)
  const elements = [...plates.keys()].sort((a, b) => Number(b.dataset.selected === 'true') - Number(a.dataset.selected === 'true'))
  const spots = elements.map((element) => plates.get(element)!)
  const shifts = settle(
    elements.map((element, index) => ({ ...spots[index]!, w: element.offsetWidth, h: element.offsetHeight })),
    top,
  )
  elements.forEach((element, index) => {
    const spot = spots[index]!
    const shift = Math.round(shifts[index]!)
    const moved = `${Math.round(spot.slide)}px ${shift}px`
    if (moved === spot.moved) return
    if (!reduced && Math.abs(shift - spot.shift) > HOP) element.animate({ opacity: [0, 1] }, 180)
    spot.shift = shift
    spot.moved = moved
    element.style.translate = moved
  })
}

/** A colour bright enough to pass the bloom threshold. */
const glow = (hex: string, strength = 2.3) => new Color(hex).multiplyScalar(strength)

function useGlow(activity: Activity, strength = 2.3) {
  return useMemo(() => glow(activityColor[activity], activity === 'idle' ? 0.9 : strength), [activity, strength])
}

// The ring has a shape per state, so it reads without its colour:
// whole when nothing moves, one open arc for work, two for a new attempt, four dashes for a wait, three for a failure.
const RING: Record<Activity, { arcs: number; drawn: number; inner: number }> = {
  idle: { arcs: 1, drawn: 1, inner: 0.87 },
  queued: { arcs: 1, drawn: 1, inner: 0.84 },
  completed: { arcs: 1, drawn: 1, inner: 0.78 },
  running: { arcs: 1, drawn: 0.72, inner: 0.8 },
  recovering: { arcs: 2, drawn: 0.7, inner: 0.8 },
  waiting: { arcs: 4, drawn: 0.6, inner: 0.8 },
  failed: { arcs: 3, drawn: 0.78, inner: 0.8 },
}

/** The ring on the floor that carries a state: it turns while work runs and pulses while it waits. */
function StateRing({ activity }: { activity: Activity }) {
  const ring = useRef<Group>(null)
  const reduced = useContext(ReducedMotion)
  const color = useGlow(activity)
  const { arcs, drawn, inner } = RING[activity]
  const turning = !reduced && (activity === 'running' || activity === 'recovering')

  useFrame(({ clock }, delta) => {
    const group = ring.current
    if (!group) return
    if (turning) group.rotation.z -= delta * (activity === 'recovering' ? 4.2 : 1.7)
    const beat = activity === 'waiting' ? 3.6 : activity === 'failed' ? 9 : 0
    const opacity = beat && !reduced ? 0.55 + 0.45 * Math.sin(clock.elapsedTime * beat) : 1
    for (const arc of group.children) ((arc as Mesh).material as MeshBasicMaterial).opacity = opacity
  })

  return (
    <group ref={ring} rotation={FLAT} position={[0, 0.05, 0]}>
      {Array.from({ length: arcs }, (_, index) => (
        <mesh key={index}>
          <ringGeometry
            args={[inner, 0.93, Math.ceil(72 / arcs), 1, (index / arcs) * Math.PI * 2, ((Math.PI * 2) / arcs) * drawn]}
          />
          <meshBasicMaterial color={color} toneMapped={false} transparent />
        </mesh>
      ))}
    </group>
  )
}

/** Grows a newly created bot into place. */
function Spawn({ children }: { children: ReactNode }) {
  const group = useRef<Group>(null)
  const reduced = useContext(ReducedMotion)
  const progress = useRef(reduced ? 1 : 0)
  useFrame((_, delta) => {
    if (!group.current || progress.current >= 1) return
    progress.current = Math.min(1, progress.current + delta / 0.7)
    const p = progress.current
    group.current.scale.setScalar(1 - Math.pow(1 - p, 3) + Math.sin(p * Math.PI) * 0.14)
  })
  return (
    <group ref={group} scale={reduced ? 1 : 0.001}>
      {children}
    </group>
  )
}

interface StationProps {
  /** Where it works. A walker starts here and then goes where the crowd takes it. */
  at: Point
  /** Set for a bot that walks. A machine or the Gateway stays at `at`. */
  walkerId?: string
  name: string
  status: Status
  selected: boolean
  onSelect: () => void
  /** Height of the name plate above the floor. */
  plateAt: number
  /** Show the status in words on the plate. From far away the plates stay short so they do not collide. */
  detail: boolean
  children: ReactNode
}

/** A bot, a machine or the Gateway on the floor: a dark base with a state ring, the body, and a name plate. */
export function Station({ at, walkerId, name, status, selected, onSelect, plateAt, detail, children }: StationProps) {
  const [hovered, setHovered] = useState(false)
  useCursor(hovered)
  const color = activityColor[status.activity]
  const group = useRef<Group>(null)
  const plate = useRef<HTMLButtonElement>(null)
  const anchor = useMemo(() => new Vector3(), [])
  const spot = useRef({ x: 0, y: 0, slide: 0, shift: 0, moved: '' })
  /** Half the width of the plate, in pixels. A hidden plate has no width, so the last one seen is kept. */
  const reach = useRef(70)

  // The priority puts this after the camera controls, and before the plates are settled and this station's own plate is placed,
  // also for a bot that was created later. A station that ran after those would be a frame behind, and its plate would overlap
  // another one while the camera moves.
  useFrame(({ camera, size }) => {
    const walker = walkerId ? walkerOf(walkerId) : undefined
    const x = walker?.x ?? at[0]
    const z = walker?.z ?? at[1]
    if (group.current) {
      group.current.position.set(x, 0, z)
      group.current.rotation.y = walker?.heading ?? 0
    }
    // The camera has moved in this frame, and its matrices are only brought up to date when it renders.
    camera.updateMatrixWorld()
    // Next to a panel a plate slides inwards, so it stays whole and its bot keeps its name.
    // It hides once the bot itself is under the HUD: the scene fades out there, and a name over a faded bot points at nothing.
    const element = plate.current
    if (!element) return
    const feet = (1 - anchor.set(x, 0, z).project(camera).y) * 0.5 * size.height
    anchor.set(x, plateAt, z).project(camera)
    const px = (anchor.x + 1) * 0.5 * size.width
    const py = (1 - anchor.y) * 0.5 * size.height
    const insets = hudInsets(size.width, size.height, useConsole.getState().focus.kind !== 'overview')
    if (element.offsetWidth) reach.current = element.offsetWidth / 2
    const clear = px > insets.left && px < size.width - insets.right && py - 20 > insets.top && feet < size.height - insets.bottom
    if (element.hidden === clear) element.hidden = !clear
    if (clear) {
      const placed = MathUtils.clamp(px, insets.left + reach.current, size.width - insets.right - reach.current)
      spot.current.x = placed
      spot.current.slide = placed - px
      spot.current.y = py
      plates.set(element, spot.current)
    } else plates.delete(element)
  }, -0.5)

  return (
    <group
      ref={group}
      onClick={(event) => {
        event.stopPropagation()
        onSelect()
      }}
      onPointerOver={(event) => {
        event.stopPropagation()
        setHovered(true)
      }}
      onPointerOut={() => setHovered(false)}
    >
      {selected && (
        <mesh rotation={FLAT} position={[0, 0.024, 0]}>
          <ringGeometry args={[1.06, 1.15, 64]} />
          <meshBasicMaterial color={palette.brass} />
        </mesh>
      )}
      <mesh rotation={FLAT} position={[0, 0.02, 0]} receiveShadow>
        <circleGeometry args={[1.06, 64]} />
        <meshLambertMaterial color={palette.ink} />
      </mesh>
      <StateRing activity={status.activity} />
      <Spawn>{children}</Spawn>
      <Html position={[0, plateAt, 0]} center zIndexRange={[5, 0]}>
        <button
          ref={plate}
          type="button"
          className="plate"
          data-selected={selected}
          data-detail={detail || selected}
          onClick={(event) => {
            // The plate sits inside the element the scene listens on. Unstopped, the same click reaches the scene as a miss and clears the selection.
            event.stopPropagation()
            onSelect()
          }}
          aria-label={`${name}, ${status.text}`}
          aria-pressed={selected}
        >
          <StateIcon activity={status.activity} />
          <span className="plate__name">{name}</span>
          <span className="plate__status" style={{ color }}>
            {status.text}
          </span>
        </button>
      </Html>
    </group>
  )
}

interface BodyProps {
  activity: Activity
  /** Offsets the idle motion, so bots do not move in step. */
  phase: number
}

/** An Agent Bot or the Chief: a two-eyed walker that reasons, so it walks about, looks around, types and slumps. */
export function WalkerBody({
  activity,
  phase,
  uniform,
  walkerId,
  chief = false,
}: BodyProps & { uniform: string; walkerId: string; chief?: boolean }) {
  const body = useRef<Group>(null)
  const legs = useRef<Group>(null)
  const head = useRef<Group>(null)
  const eyes = useRef<Group>(null)
  const armLeft = useRef<Mesh>(null)
  const armRight = useRef<Mesh>(null)
  const halo = useRef<Mesh>(null)
  const stride = useRef(0)
  const reduced = useContext(ReducedMotion)
  const light = useGlow(activity, 2.6)
  const down = activity === 'failed'

  useFrame(({ clock }, delta) => {
    if (!body.current || !legs.current || !head.current || !eyes.current || !armLeft.current || !armRight.current) return
    const t = clock.elapsedTime + phase
    const live = !reduced
    const speed = walkerOf(walkerId)?.speed ?? 0
    // How much of a walk this is, from standing to a full stride.
    const gait = Math.min(1, speed / 0.7)
    // Work is done at the desk, so the hands only type while the bot stands.
    const working = activity === 'running' && gait < 0.1
    stride.current += speed * delta * 5.6
    const step = Math.sin(stride.current)
    const lift = Math.cos(stride.current)

    const [left, right] = legs.current.children
    left!.position.set(-0.17, 0.13 + Math.max(0, lift) * 0.05 * gait, step * 0.13 * gait)
    right!.position.set(0.17, 0.13 + Math.max(0, -lift) * 0.05 * gait, -step * 0.13 * gait)

    const idle = live && !down ? Math.sin(t * (working ? 6 : 1.8)) * (working ? 0.022 : 0.014) : 0
    body.current.position.y = gait > 0.1 ? Math.abs(lift) * 0.03 * gait : idle
    body.current.rotation.x = MathUtils.damp(body.current.rotation.x, down ? 0.36 : gait * 0.07, 7, delta)
    head.current.rotation.x = MathUtils.damp(head.current.rotation.x, down ? 0.4 : activity === 'waiting' ? -0.14 : 0, 7, delta)
    head.current.rotation.y = live && !down && !working && gait < 0.1 ? Math.sin(t * 0.7) * 0.16 : 0
    head.current.rotation.z = live && working ? Math.sin(t * 3.2) * 0.05 : 0
    const reach = working ? -0.95 : down ? 0.18 : 0
    armLeft.current.rotation.x = reach + (live && working ? Math.sin(t * 13) * 0.22 : 0) - step * 0.5 * gait
    armRight.current.rotation.x = reach + (live && working ? Math.cos(t * 13) * 0.22 : 0) + step * 0.5 * gait
    const blink = live && t % 3.6 < 0.11
    eyes.current.scale.y = down || blink ? 0.16 : 1
    if (halo.current && live) halo.current.rotation.z += delta * (activity === 'running' ? 1.8 : 0.5)
  })

  const torsoHeight = chief ? 0.72 : 0.5
  const shoulder = 0.26 + torsoHeight - 0.06
  const headAt = 0.26 + torsoHeight + 0.34
  const skin = chief ? palette.wall : uniform

  return (
    <group scale={chief ? 1.46 : 1.2}>
      <group ref={legs}>
        {[-0.17, 0.17].map((x) => (
          <mesh key={x} position={[x, 0.13, 0]} castShadow>
            <boxGeometry args={[0.2, 0.26, 0.26]} />
            <meshLambertMaterial color={palette.ink} />
          </mesh>
        ))}
      </group>
      <group ref={body}>
        <mesh position={[0, 0.26 + torsoHeight / 2, 0]} castShadow>
          <boxGeometry args={[0.68, torsoHeight, 0.46]} />
          <meshLambertMaterial color={uniform} />
        </mesh>
        <mesh position={[0, shoulder - 0.12, 0.235]}>
          <boxGeometry args={[0.22, 0.1, 0.02]} />
          <meshBasicMaterial color={light} toneMapped={false} />
        </mesh>
        {chief &&
          [-0.4, 0.4].map((x) => (
            <mesh key={x} position={[x, shoulder + 0.07, 0]} castShadow>
              <boxGeometry args={[0.24, 0.08, 0.5]} />
              <meshLambertMaterial color={palette.brass} />
            </mesh>
          ))}
        <mesh ref={armLeft} position={[-0.43, shoulder, 0]} castShadow>
          <boxGeometry args={[0.15, 0.42, 0.2]} />
          <meshLambertMaterial color={uniform} />
        </mesh>
        <mesh ref={armRight} position={[0.43, shoulder, 0]} castShadow>
          <boxGeometry args={[0.15, 0.42, 0.2]} />
          <meshLambertMaterial color={uniform} />
        </mesh>

        <group ref={head} position={[0, headAt, 0]}>
          <mesh castShadow>
            <boxGeometry args={[0.86, 0.6, 0.66]} />
            <meshLambertMaterial color={skin} />
          </mesh>
          {[-0.47, 0.47].map((x) => (
            <mesh key={x} position={[x, 0, 0]} castShadow>
              <boxGeometry args={[0.09, 0.26, 0.26]} />
              <meshLambertMaterial color={chief ? palette.brass : palette.wall} />
            </mesh>
          ))}
          <mesh position={[0, 0.01, 0.335]}>
            <boxGeometry args={[0.7, 0.3, 0.03]} />
            <meshLambertMaterial color={palette.ink} />
          </mesh>
          <group ref={eyes} position={[0, 0.01, 0.356]}>
            {[-0.17, 0.17].map((x) => (
              <mesh key={x} position={[x, 0, 0]}>
                <boxGeometry args={[0.15, 0.12, 0.02]} />
                <meshBasicMaterial color={down ? '#6a6f7b' : '#ffffff'} toneMapped={down} />
              </mesh>
            ))}
          </group>
          {chief ? (
            <mesh ref={halo} position={[0, 0.52, 0]} rotation={FLAT}>
              <torusGeometry args={[0.3, 0.035, 8, 6]} />
              <meshBasicMaterial color={light} toneMapped={false} />
            </mesh>
          ) : (
            <>
              <mesh position={[0, 0.4, 0]}>
                <boxGeometry args={[0.05, 0.2, 0.05]} />
                <meshLambertMaterial color={palette.ink} />
              </mesh>
              <mesh position={[0, 0.55, 0]}>
                <boxGeometry args={[0.14, 0.14, 0.14]} />
                <meshBasicMaterial color={light} toneMapped={false} />
              </mesh>
            </>
          )}
        </group>
      </group>
    </group>
  )
}

const LAMP_PENDING = new Color('#4b505c')

/** A Workflow Bot: a one-eyed machine on a belt. It does not reason and does not walk; it runs its steps in order. */
export function MachineBody({ activity, phase, step, steps }: BodyProps & { step: number | null; steps: number }) {
  const press = useRef<Mesh>(null)
  const parcels = useRef<Group>(null)
  const reduced = useContext(ReducedMotion)
  const light = useGlow(activity, 2.6)
  const done = useMemo(() => glow(activityColor.completed, 2), [])
  const working = activity === 'running'
  const finished = activity === 'completed'

  useFrame(({ clock }) => {
    if (!press.current || !parcels.current) return
    const t = clock.elapsedTime + phase
    const live = working && !reduced
    // A strict beat: down fast, up slow. Nothing here looks around.
    press.current.position.y = 1.36 + (live ? Math.abs(Math.sin(t * 3.4)) * 0.22 : 0.22)
    parcels.current.children.forEach((parcel, index) => {
      parcel.position.x = live ? ((t * 0.9 + index * 1.56) % 4.68) - 2.34 : index * 1.56 - 1.56
    })
  })

  return (
    <group scale={1.1}>
      <mesh position={[0, 0.055, 0.86]} receiveShadow>
        <boxGeometry args={[5, 0.07, 0.62]} />
        <meshLambertMaterial color={palette.ink} />
      </mesh>
      <group ref={parcels} position={[0, 0.2, 0.86]}>
        {[0, 1, 2].map((index) => (
          <mesh key={index} castShadow>
            <boxGeometry args={[0.34, 0.22, 0.34]} />
            <meshLambertMaterial color={palette.wall} />
          </mesh>
        ))}
      </group>

      <mesh position={[0, 0.4, -0.1]} castShadow>
        <boxGeometry args={[1.5, 0.8, 1.05]} />
        <meshLambertMaterial color={palette.ochre} />
      </mesh>
      <mesh position={[0, 0.1, -0.1]}>
        <boxGeometry args={[1.53, 0.14, 1.08]} />
        <meshLambertMaterial color={palette.ink} />
      </mesh>
      <mesh position={[0, 1.02, -0.2]} castShadow>
        <boxGeometry args={[0.92, 0.46, 0.78]} />
        <meshLambertMaterial color={palette.ochre} />
      </mesh>
      <mesh position={[0, 1.04, 0.2]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.2, 0.2, 0.08, 20]} />
        <meshLambertMaterial color={palette.ink} />
      </mesh>
      <mesh position={[0, 1.04, 0.245]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.1, 0.1, 0.02, 20]} />
        <meshBasicMaterial color={light} toneMapped={false} />
      </mesh>
      <mesh ref={press} position={[0.56, 1.58, 0.52]} castShadow>
        <boxGeometry args={[0.16, 0.5, 0.16]} />
        <meshLambertMaterial color={palette.ink} />
      </mesh>

      {Array.from({ length: steps }, (_, index) => {
        const lit = finished || (step !== null && index < step)
        const current = working && step === index
        return (
          <mesh key={index} position={[(index - (steps - 1) / 2) * 0.32, 0.52, 0.432]}>
            <boxGeometry args={[0.22, 0.13, 0.03]} />
            <meshBasicMaterial color={lit ? done : current ? light : LAMP_PENDING} toneMapped={!(lit || current)} />
          </mesh>
        )
      })}
    </group>
  )
}

/** The Crew Gateway: a barrier that stays down until a delegation may leave, with a beacon for its state. */
export function GatewayBody({ activity }: { activity: Activity }) {
  const arm = useRef<Group>(null)
  const light = useGlow(activity, 2.8)
  const open = activity === 'running' || activity === 'completed'
  useFrame((_, delta) => {
    if (arm.current) arm.current.rotation.x = MathUtils.damp(arm.current.rotation.x, open ? -1.25 : 0, 5, delta)
  })
  return (
    <group position={[0.2, 0, 0]}>
      {[-0.98, 0.98].map((z) => (
        <mesh key={z} position={[0, 0.5, z]} castShadow>
          <boxGeometry args={[0.3, 1, 0.3]} />
          <meshLambertMaterial color={palette.ink} />
        </mesh>
      ))}
      <mesh position={[0, 1.12, -0.98]}>
        <boxGeometry args={[0.22, 0.22, 0.22]} />
        <meshBasicMaterial color={light} toneMapped={false} />
      </mesh>
      <group ref={arm} position={[0, 0.74, -0.98]}>
        <mesh position={[0, 0, 0.98]} castShadow>
          <boxGeometry args={[0.1, 0.14, 1.96]} />
          <meshLambertMaterial color={palette.brass} />
        </mesh>
        {[0.5, 1.1, 1.7].map((z) => (
          <mesh key={z} position={[0, 0, z]}>
            <boxGeometry args={[0.11, 0.15, 0.22]} />
            <meshLambertMaterial color={palette.ink} />
          </mesh>
        ))}
      </group>
    </group>
  )
}

/** The Chief's plan table: one chip per task of the goal, in the colour of its state. */
export function PlanTable({ at, chips }: { at: Point; chips: Activity[] }) {
  return (
    <group position={[at[0], 0, at[1]]}>
      <mesh position={[0, 0.36, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.95, 0.8, 0.72, 8]} />
        <meshLambertMaterial color={palette.wood} />
      </mesh>
      <mesh position={[0, 0.725, 0]}>
        <cylinderGeometry args={[0.82, 0.82, 0.02, 8]} />
        <meshLambertMaterial color={palette.ink} />
      </mesh>
      {chips.map((activity, index) => {
        const angle = (index - (chips.length - 1) / 2) * 0.62
        return (
          <mesh key={index} position={[Math.sin(angle) * 0.48, 0.76, Math.cos(angle) * 0.48 - 0.1]} rotation={[0, angle, 0]}>
            <boxGeometry args={[0.24, 0.06, 0.2]} />
            <meshBasicMaterial color={glow(activityColor[activity], activity === 'queued' ? 1 : 2.2)} toneMapped={false} />
          </mesh>
        )
      })}
    </group>
  )
}
