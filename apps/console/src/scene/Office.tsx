import { Text } from '@react-three/drei'
import archivoBlack from '@fontsource/archivo-black/files/archivo-black-latin-400-normal.woff?url'
import { useMemo } from 'react'
import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three'
import { palette } from '../theme'
import { DECK_A, DECK_B, GROUND_Y, TITLE_Z, WALKWAY, type Point } from './layout'

const FLAT: [number, number, number] = [-Math.PI / 2, 0, 0]
const WALL_HEIGHT = 0.6
const WALL_THICKNESS = 0.18
const DECK_THICKNESS = -GROUND_Y

/** A fine speckle, so the big flat floor reads as a material and not as a fill. */
function speckleTexture() {
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')!
  context.fillStyle = '#e4e4e4'
  context.fillRect(0, 0, size, size)
  for (let dot = 0; dot < 3200; dot++) {
    const light = Math.random() > 0.45
    context.fillStyle = light ? `rgba(255,255,255,${0.35 + Math.random() * 0.5})` : `rgba(0,0,40,${0.05 + Math.random() * 0.1})`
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
      <meshLambertMaterial color={palette.cobalt} map={speckle} />
    </mesh>
  )
}

function Slab({ at, size }: { at: Point; size: [number, number] }) {
  return (
    <mesh position={[at[0], -DECK_THICKNESS / 2, at[1]]} castShadow receiveShadow>
      <boxGeometry args={[size[0], DECK_THICKNESS, size[1]]} />
      <meshLambertMaterial color={palette.paper} />
    </mesh>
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
      <meshLambertMaterial color={palette.paperBright} />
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

function Rug({ at, size, color }: { at: Point; size: [number, number]; color: string }) {
  return (
    <mesh rotation={FLAT} position={[at[0], 0.012, at[1]]} receiveShadow>
      <planeGeometry args={size} />
      <meshLambertMaterial color={color} />
    </mesh>
  )
}

/** Lettering painted on a floor, read from the front. */
function FloorText({
  at,
  y = 0.02,
  size,
  color,
  children,
}: {
  at: Point
  y?: number
  size: number
  color: string
  children: string
}) {
  return (
    <Text
      font={archivoBlack}
      fontSize={size}
      letterSpacing={0.06}
      color={color}
      anchorX="left"
      anchorY="bottom"
      rotation={FLAT}
      position={[at[0], y, at[1]]}
    >
      {children}
    </Text>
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
        <mesh key={side} position={[WALKWAY.x + (side * WALKWAY.width) / 2, 0.14, frontB + length / 2]} castShadow>
          <boxGeometry args={[0.1, 0.28, length]} />
          <meshLambertMaterial color={palette.paperBright} />
        </mesh>
      ))}
    </group>
  )
}

/** The static world: the floor, both offices, the painted zones and the walkway between the Crews. */
export function Office({ crewName, peerName }: { crewName: string; peerName: string }) {
  const westA = DECK_A.x - DECK_A.w / 2
  return (
    <group>
      <Ground />
      <Deck deck={DECK_A} door={WALKWAY.door} />
      <Deck deck={DECK_B} />
      <Walkway />

      <Rug at={[-4.6, 0]} size={[3.6, 8.4]} color={palette.navy} />
      <FloorText at={[-6.1, 3.95]} size={0.3} color={palette.white}>
        CHIEF OF STAFF
      </FloorText>
      <Rug at={[1.5, -2.75]} size={[6.2, 3.4]} color="#cbd8ff" />
      <FloorText at={[-1.35, -1.2]} size={0.3} color={palette.cobalt}>
        AGENT BOTS
      </FloorText>
      <Rug at={[1.5, 2.75]} size={[6.2, 3.4]} color={palette.yellow} />
      <FloorText at={[-1.35, 4.3]} size={0.3} color={palette.ink}>
        WORKFLOW BOTS
      </FloorText>
      <Rug at={[DECK_B.x, DECK_B.z - 0.1]} size={[DECK_B.w - 1.1, DECK_B.d - 1.2]} color="#ecd4e6" />
      <FloorText at={[DECK_B.x - 0.7, DECK_B.z + DECK_B.d / 2 - 0.95]} size={0.4} color={palette.plum}>
        {peerName.toUpperCase()}
      </FloorText>

      <FloorText at={[westA, TITLE_Z]} y={GROUND_Y + 0.01} size={1.5} color={palette.white}>
        {crewName.toUpperCase()}
      </FloorText>
      <FloorText at={[westA + 0.06, TITLE_Z + 0.95]} y={GROUND_Y + 0.01} size={0.56} color={palette.yellow}>
        YOUR CREW
      </FloorText>
    </group>
  )
}
