import { Text } from '@react-three/drei'
import archivoBlack from '@fontsource/archivo-black/files/archivo-black-latin-400-normal.woff?url'
import { useMemo } from 'react'
import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three'
import { palette } from '../theme'
import {
  AGENT_AREA,
  AGENT_SLOTS,
  CHIEF_AREA,
  COFFEE_TABLE,
  COUNTER,
  DECK_A,
  DECK_B,
  DESK,
  DESK_AHEAD,
  GATEWAY_AREA,
  GROUND_Y,
  LOUNGE_AREA,
  PEER_GUEST,
  PEER_PLANT,
  PEER_SHELF,
  PLANTS,
  SHELF,
  SOFA,
  TITLE_SIZE,
  TITLE_Z,
  WALKWAY,
  WORKFLOW_AREA,
  type Point,
} from './layout'

const FLAT: [number, number, number] = [-Math.PI / 2, 0, 0]
const WALL_HEIGHT = 0.6
const WALL_THICKNESS = 0.18
const DECK_THICKNESS = -GROUND_Y

type Triple = [number, number, number]

function Box({ at, size, color, shadow = true }: { at: Triple; size: Triple; color: string; shadow?: boolean }) {
  return (
    <mesh position={at} castShadow={shadow} receiveShadow>
      <boxGeometry args={size} />
      <meshLambertMaterial color={color} />
    </mesh>
  )
}

/** A fine speckle, so the big flat ground reads as a material and not as a fill. */
function speckleTexture() {
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')!
  context.fillStyle = '#e4e4e4'
  context.fillRect(0, 0, size, size)
  for (let dot = 0; dot < 3200; dot++) {
    const light = Math.random() > 0.45
    context.fillStyle = light
      ? `rgba(255,255,255,${0.35 + Math.random() * 0.5})`
      : `rgba(0,0,0,${0.06 + Math.random() * 0.12})`
    const side = 0.8 + Math.random() * 1.3
    context.fillRect(Math.random() * size, Math.random() * size, side, side)
  }
  const texture = new CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.repeat.set(90, 90)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

function Ground() {
  const speckle = useMemo(() => speckleTexture(), [])
  return (
    <mesh rotation={FLAT} position={[0, GROUND_Y, 0]} receiveShadow>
      <planeGeometry args={[700, 700]} />
      <meshLambertMaterial color={palette.ground} map={speckle} />
    </mesh>
  )
}

function Slab({ at, size }: { at: Point; size: [number, number] }) {
  return (
    <Box at={[at[0], -DECK_THICKNESS / 2, at[1]]} size={[size[0], DECK_THICKNESS, size[1]]} color={palette.floor} />
  )
}

function Wall({ from, to }: { from: Point; to: Point }) {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1])
  return (
    <mesh
      position={[(from[0] + to[0]) / 2, WALL_HEIGHT / 2, (from[1] + to[1]) / 2]}
      rotation={[0, -Math.atan2(to[1] - from[1], to[0] - from[0]), 0]}
      castShadow
      receiveShadow
    >
      <boxGeometry args={[length + WALL_THICKNESS, WALL_HEIGHT, WALL_THICKNESS]} />
      <meshLambertMaterial color={palette.wall} />
    </mesh>
  )
}

/** A raised office floor with low walls, open at the front. `door` cuts a doorway into the east wall. */
function Deck({ deck, door }: { deck: typeof DECK_A; door?: number }) {
  const west = deck.x - deck.w / 2
  const east = deck.x + deck.w / 2
  const north = deck.z - deck.d / 2
  const south = deck.z + deck.d / 2
  const gap = WALKWAY.width / 2 + 0.2
  return (
    <group>
      <Slab at={[deck.x, deck.z]} size={[deck.w, deck.d]} />
      <Wall from={[west, north]} to={[east, north]} />
      <Wall from={[west, north]} to={[west, south]} />
      {door === undefined ? (
        <Wall from={[east, north]} to={[east, south]} />
      ) : (
        <>
          <Wall from={[east, north]} to={[east, door - gap]} />
          <Wall from={[east, door + gap]} to={[east, south]} />
        </>
      )}
      <Wall from={[west, south]} to={[west + 1.3, south]} />
      <Wall from={[east - 1.3, south]} to={[east, south]} />
    </group>
  )
}

/** A soft floor area. It marks a part of the open room without closing it off. */
function Rug({ at, size, color }: { at: Point; size: [number, number] | number; color: string }) {
  return (
    <mesh rotation={FLAT} position={[at[0], 0.012, at[1]]} receiveShadow>
      {typeof size === 'number' ? <circleGeometry args={[size, 64]} /> : <planeGeometry args={size} />}
      <meshLambertMaterial color={color} />
    </mesh>
  )
}

/** Lettering painted on a floor, read from the front. */
function FloorText({
  at,
  y = 0.02,
  size,
  color = palette.ink,
  opacity = 1,
  children,
}: {
  at: Point
  y?: number
  size: number
  color?: string
  opacity?: number
  children: string
}) {
  return (
    <Text
      font={archivoBlack}
      fontSize={size}
      letterSpacing={0.06}
      color={color}
      fillOpacity={opacity}
      anchorX="left"
      anchorY="bottom"
      rotation={FLAT}
      position={[at[0], y, at[1]]}
    >
      {children}
    </Text>
  )
}

/** A rectangular floor area, with its name painted in the corner nearest the viewer. */
function Area({ area, color, children }: { area: typeof AGENT_AREA; color: string; children?: string }) {
  return (
    <>
      <Rug at={[area.x, area.z]} size={[area.w, area.d]} color={color} />
      {children && (
        <FloorText at={[area.x - area.w / 2 + 0.3, area.z + area.d / 2 - 0.26]} size={0.42} opacity={0.36}>
          {children}
        </FloorText>
      )}
    </>
  )
}

/** A desk with a laptop. Whoever works at `seat` stands north of it and faces the viewer. */
function Desk({ seat }: { seat: Point }) {
  return (
    <group position={[seat[0], 0, seat[1] + DESK_AHEAD]}>
      <Box at={[0, 0.63, 0]} size={[DESK.w, 0.06, DESK.d]} color={palette.wood} />
      {[-1, 1].map((side) => (
        <Box
          key={side}
          at={[side * (DESK.w / 2 - 0.05), 0.3, 0]}
          size={[0.06, 0.6, DESK.d - 0.08]}
          color={palette.wall}
        />
      ))}
      <Box at={[0, 0.672, -0.08]} size={[0.46, 0.024, 0.3]} color={palette.ink} shadow={false} />
      <mesh position={[0, 0.8, 0.1]} rotation={[0.3, 0, 0]} castShadow>
        <boxGeometry args={[0.46, 0.3, 0.02]} />
        <meshLambertMaterial color={palette.ink} />
      </mesh>
      <Box at={[0.52, 0.71, -0.06]} size={[0.1, 0.1, 0.1]} color={palette.wall} />
    </group>
  )
}

function Sofa() {
  const { x, z, w, d } = SOFA
  return (
    <group position={[x, 0, z]}>
      <Box at={[0.06, 0.22, 0]} size={[w - 0.12, 0.28, d - 0.36]} color={palette.slate} />
      <Box at={[-w / 2 + 0.13, 0.42, 0]} size={[0.26, 0.84, d]} color={palette.slate} />
      {[-1, 1].map((side) => (
        <Box key={side} at={[0.06, 0.3, side * (d / 2 - 0.1)]} size={[w - 0.12, 0.6, 0.2]} color={palette.slate} />
      ))}
    </group>
  )
}

function CoffeeTable() {
  const { x, z, w, d } = COFFEE_TABLE
  return (
    <group position={[x, 0, z]}>
      <Box at={[0, 0.36, 0]} size={[w, 0.06, d]} color={palette.wood} />
      <Box at={[0, 0.17, 0]} size={[w - 0.3, 0.33, d - 0.4]} color={palette.ink} />
      <Box at={[0.1, 0.43, 0.2]} size={[0.3, 0.05, 0.22]} color={palette.wall} shadow={false} />
    </group>
  )
}

/** The coffee corner: a counter against the north wall. */
function Counter() {
  const { x, z, w, d } = COUNTER
  return (
    <group position={[x, 0, z]}>
      <Box at={[0, 0.42, 0]} size={[w, 0.84, d]} color={palette.wall} />
      <Box at={[0, 0.87, 0]} size={[w + 0.06, 0.06, d + 0.06]} color={palette.wood} />
      <Box at={[-0.65, 1.14, -0.04]} size={[0.42, 0.48, 0.36]} color={palette.ink} />
      {[0.1, 0.36, 0.62].map((cup) => (
        <Box key={cup} at={[cup, 0.95, 0.05]} size={[0.11, 0.11, 0.11]} color={palette.wall} shadow={false} />
      ))}
    </group>
  )
}

const BOOKS = [palette.denim, palette.ochre, palette.plum, palette.leaf, palette.slate, palette.wall]

/** Open shelves against a north wall, with a few books on each board. */
function Shelf({ block }: { block: typeof SHELF }) {
  const { x, z, w, d } = block
  const boards = [0.42, 0.9, 1.38]
  return (
    <group position={[x, 0, z]}>
      {[-1, 1].map((side) => (
        <Box key={side} at={[side * (w / 2 - 0.03), 0.72, 0]} size={[0.06, 1.44, d]} color={palette.wood} />
      ))}
      {boards.map((y) => (
        <Box key={y} at={[0, y, 0]} size={[w - 0.1, 0.05, d]} color={palette.wood} />
      ))}
      {boards.slice(0, 2).flatMap((y, row) =>
        Array.from({ length: Math.floor((w - 0.5) / 0.19) }, (_, index) => {
          const book = index + row * 3
          // Every fourth place is left empty, so the rows do not look stamped.
          if (book % 4 === 3) return null
          const height = 0.3 + ((book * 7) % 5) * 0.022
          return (
            <Box
              key={`${row}-${index}`}
              at={[-w / 2 + 0.34 + index * 0.19, y + 0.025 + height / 2, 0.02]}
              size={[0.13, height, d - 0.16]}
              color={BOOKS[book % BOOKS.length]!}
              shadow={false}
            />
          )
        }),
      )}
    </group>
  )
}

function Plant({ at }: { at: Point }) {
  return (
    <group position={[at[0], 0, at[1]]}>
      <Box at={[0, 0.21, 0]} size={[0.42, 0.42, 0.42]} color={palette.wall} />
      <Box at={[0, 0.6, 0]} size={[0.62, 0.36, 0.62]} color={palette.leaf} />
      <Box at={[0.05, 0.92, -0.04]} size={[0.46, 0.3, 0.46]} color={palette.leaf} />
      <Box at={[-0.03, 1.19, 0.03]} size={[0.28, 0.26, 0.28]} color={palette.leaf} />
    </group>
  )
}

/** The only way between the Crews: out of the east door, then north to the paired Crew's open front. */
function Walkway() {
  const eastA = DECK_A.x + DECK_A.w / 2
  const frontB = DECK_B.z + DECK_B.d / 2
  const landingDepth = WALKWAY.width + 0.9
  const landingEnd = WALKWAY.door - landingDepth / 2
  const length = landingEnd - frontB
  const landingWidth = WALKWAY.x + WALKWAY.width / 2 - eastA
  return (
    <group>
      <Slab at={[eastA + landingWidth / 2, WALKWAY.door]} size={[landingWidth, landingDepth]} />
      <Slab at={[WALKWAY.x, frontB + length / 2]} size={[WALKWAY.width, length]} />
      {[-1, 1].map((side) => (
        <Box
          key={side}
          at={[WALKWAY.x + (side * WALKWAY.width) / 2, 0.14, frontB + length / 2]}
          size={[0.1, 0.28, length]}
          color={palette.wall}
        />
      ))}
    </group>
  )
}

/** The static world: the ground, the open office and its furniture, the paired Crew's office, and the walkway between them. */
export function Office({ crewName, peerName }: { crewName: string; peerName: string }) {
  const westA = DECK_A.x - DECK_A.w / 2
  return (
    <group>
      <Ground />
      <Deck deck={DECK_A} door={WALKWAY.door} />
      <Deck deck={DECK_B} />
      <Walkway />

      <Rug at={[CHIEF_AREA.x, CHIEF_AREA.z]} size={CHIEF_AREA.radius} color={palette.stone} />
      <FloorText at={[CHIEF_AREA.x + 1.2, CHIEF_AREA.z + CHIEF_AREA.radius + 0.9]} size={0.42} opacity={0.36}>
        CHIEF OF STAFF
      </FloorText>
      <Area area={AGENT_AREA} color={palette.mist}>
        AGENT BOTS
      </Area>
      <Area area={WORKFLOW_AREA} color={palette.sand}>
        WORKFLOW BOTS
      </Area>
      <Area area={GATEWAY_AREA} color={palette.mauve}>
        CREW GATEWAY
      </Area>
      <Area area={LOUNGE_AREA} color={palette.sage} />

      {AGENT_SLOTS.map((seat) => (
        <Desk key={seat.join()} seat={seat} />
      ))}
      <Sofa />
      <CoffeeTable />
      <Counter />
      <Shelf block={SHELF} />
      {PLANTS.map((at) => (
        <Plant key={at.join()} at={at} />
      ))}

      <Rug at={[DECK_B.x, DECK_B.z]} size={[DECK_B.w - 0.9, DECK_B.d - 0.9]} color={palette.mauve} />
      <FloorText at={[DECK_B.x - DECK_B.w / 2 + 0.7, DECK_B.z + DECK_B.d / 2 - 0.62]} size={0.3} color={palette.plum}>
        {peerName.toUpperCase()}
      </FloorText>
      <Desk seat={PEER_GUEST} />
      <Shelf block={PEER_SHELF} />
      <Plant at={PEER_PLANT} />

      <FloorText at={[westA, TITLE_Z]} y={GROUND_Y + 0.01} size={TITLE_SIZE} color={palette.wall}>
        {crewName.toUpperCase()}
      </FloorText>
      <FloorText at={[westA + 0.05, TITLE_Z + 0.84]} y={GROUND_Y + 0.01} size={TITLE_SIZE * 0.38} color={palette.brass}>
        YOUR CREW
      </FloorText>
    </group>
  )
}
