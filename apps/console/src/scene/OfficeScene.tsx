import { PerformanceMonitor } from '@react-three/drei'
import { Canvas } from '@react-three/fiber'
import { Bloom, EffectComposer, N8AO, Vignette } from '@react-three/postprocessing'
import { useMemo, useState } from 'react'
import { childTasks, rootTask, taskActivity } from '../crew/reducer'
import type { CrewState } from '../crew/types'
import { botStatus, gatewayStatus, peerStatus } from '../status'
import { useConsole } from '../store'
import { palette } from '../theme'
import { GatewayBody, MachineBody, PlanTable, Station, WalkerBody } from './Bots'
import { CameraRig } from './CameraRig'
import { Flow, type Lane } from './Flow'
import { CHIEF, GATEWAY, PEER_CHIEF, PEER_GUEST, PLAN_TABLE, pathBetween, peerPath, stationsFor } from './layout'
import { ReducedMotion, useReducedMotion } from './motion'
import { Office } from './Office'

const chiefLane = pathBetween(CHIEF, GATEWAY, 0.05)

/** Everything that changes with the Crew: who is on the floor, what they are doing, and where tasks travel. */
function CrewFloor({ crew }: { crew: CrewState }) {
  const events = useConsole((state) => state.events)
  const selection = useConsole((state) => state.selection)
  const select = useConsole((state) => state.select)
  const detail = useConsole((state) => state.focus.kind !== 'overview')
  const stations = useMemo(() => stationsFor(crew.bots), [crew.bots])
  const curves = useMemo(
    () => new Map([...stations].map(([botId, station]) => [botId, pathBetween(CHIEF, station)])),
    [stations],
  )

  const peer = crew.peers[0]
  const gateway = gatewayStatus(crew)
  const guest = peer ? peerStatus(crew, peer) : null
  const root = rootTask(crew)
  const chips = root ? childTasks(crew, root.id).map((task) => taskActivity(crew, task)) : []
  const peerSelected = selection?.kind === 'peer'

  const lanes: Lane[] = crew.bots
    .filter((bot) => bot.role !== 'chief')
    .map((bot) => ({ id: bot.id, curve: curves.get(bot.id)!, activity: botStatus(crew, bot).activity }))
  if (peer && guest) {
    lanes.push({ id: 'gateway', curve: chiefLane, activity: gateway.activity })
    lanes.push({ id: 'peer', curve: peerPath, activity: guest.activity === 'idle' ? gateway.activity : guest.activity })
  }

  return (
    <group>
      <Flow lanes={lanes} events={events} crew={crew} stations={stations} />
      <PlanTable at={PLAN_TABLE} chips={chips} />

      {crew.bots.map((bot) => {
        const at = stations.get(bot.id)!
        const status = botStatus(crew, bot)
        const phase = at[0] * 1.7 + at[1]
        const run = crew.runs.findLast((candidate) => candidate.botId === bot.id)
        return (
          <Station
            key={bot.id}
            at={at}
            name={bot.name}
            status={status}
            selected={selection?.kind === 'bot' && selection.id === bot.id}
            onSelect={() => select({ kind: 'bot', id: bot.id })}
            plateAt={bot.role === 'chief' ? 3.05 : bot.role === 'agent' ? 2.38 : 2.3}
            detail={detail}
          >
            {bot.workflow ? (
              <MachineBody
                activity={status.activity}
                phase={phase}
                step={run?.step ?? null}
                steps={bot.workflow.steps.length}
              />
            ) : (
              <WalkerBody
                activity={status.activity}
                phase={phase}
                uniform={bot.role === 'chief' ? palette.ink : palette.cobalt}
                chief={bot.role === 'chief'}
              />
            )}
          </Station>
        )
      })}

      {peer && guest && (
        <>
          <Station
            at={GATEWAY}
            name="Crew Gateway"
            status={gateway}
            selected={peerSelected}
            onSelect={() => select({ kind: 'peer', id: peer.id })}
            plateAt={1.85}
            detail={detail}
          >
            <GatewayBody activity={gateway.activity} />
          </Station>
          <Station
            at={PEER_CHIEF}
            name="Chief"
            status={{ activity: 'idle', text: 'standing by' }}
            selected={false}
            onSelect={() => select({ kind: 'peer', id: peer.id })}
            plateAt={3.05}
            detail={detail}
          >
            <WalkerBody activity="idle" phase={2.1} uniform={palette.plum} chief />
          </Station>
          <Station
            at={PEER_GUEST}
            name="Guest bot"
            status={guest}
            selected={false}
            onSelect={() => select({ kind: 'peer', id: peer.id })}
            plateAt={2.38}
            detail={detail}
          >
            <WalkerBody activity={guest.activity} phase={4.4} uniform={palette.plum} />
          </Station>
        </>
      )}
    </group>
  )
}

/** The 3D office: the Crew as a place you can look into. */
export function OfficeScene() {
  const crew = useConsole((state) => state.crew)
  const select = useConsole((state) => state.select)
  const reducedMotion = useReducedMotion()
  // Start sharp, then let the frame rate decide: fewer pixels first, and no post-processing as the last resort.
  const [quality, setQuality] = useState(1)
  const [effects, setEffects] = useState(true)
  const sharpest = Math.min(window.devicePixelRatio, 2)

  return (
    <Canvas
      className="scene"
      flat
      shadows="percentage"
      dpr={1 + (sharpest - 1) * quality}
      camera={{ fov: 30, near: 1, far: 420, position: [-34, 42, 58] }}
      onPointerMissed={() => select(null)}
    >
      <color attach="background" args={[palette.cobaltDeep]} />
      <fog attach="fog" args={[palette.cobaltDeep, 90, 300]} />
      {/* Quality only steps down, so it cannot flip back and forth. The monitor reads about 4 high, so 54 is 50 real frames. */}
      {/* shortcut: a display capped below 50 Hz always ends at the lowest quality; compare with the refresh rate if that matters. */}
      <PerformanceMonitor
        bounds={() => [54, Infinity]}
        onDecline={() => (quality > 0 ? setQuality(quality - 0.25) : setEffects(false))}
      />
      <hemisphereLight args={['#ffffff', '#8fa2e8', 1.9]} />
      <directionalLight
        position={[-17, 24, 11]}
        intensity={1.9}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-18}
        shadow-camera-right={22}
        shadow-camera-top={24}
        shadow-camera-bottom={-14}
        shadow-camera-near={4}
        shadow-camera-far={90}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
      />
      <ReducedMotion value={reducedMotion}>
        <Office crewName={crew?.crew.name ?? ''} peerName={crew?.peers[0]?.name ?? ''} />
        {crew && <CrewFloor crew={crew} />}
        <CameraRig reducedMotion={reducedMotion} />
      </ReducedMotion>
      {effects && (
        <EffectComposer multisampling={4} enableNormalPass={false}>
          <N8AO aoRadius={0.9} distanceFalloff={0.8} intensity={2.2} color="#0d1a66" halfRes />
          <Bloom mipmapBlur luminanceThreshold={1.05} luminanceSmoothing={0.2} intensity={0.75} radius={0.72} />
          <Vignette offset={0.32} darkness={0.5} />
        </EffectComposer>
      )}
    </Canvas>
  )
}
