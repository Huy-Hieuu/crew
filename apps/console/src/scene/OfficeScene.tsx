import { PerformanceMonitor } from '@react-three/drei'
import { Canvas, useFrame } from '@react-three/fiber'
import { Bloom, EffectComposer, N8AO, Vignette } from '@react-three/postprocessing'
import { useContext, useEffect, useMemo, useState } from 'react'
import { childTasks, rootTask, taskActivity } from '../crew/reducer'
import type { CrewState } from '../crew/types'
import { botStatus, gatewayStatus, peerStatus } from '../status'
import { useConsole } from '../store'
import { palette } from '../theme'
import { GatewayBody, MachineBody, PlanTable, Station, WalkerBody, settlePlates } from './Bots'
import { CameraRig } from './CameraRig'
import { PEER_CHIEF_ID, PEER_GUEST_ID, rolesFor, stepCrowd, syncCrowd } from './crowd'
import { Flow, type Lane } from './Flow'
import { GATEWAY, PEER_CHIEF, PEER_GUEST, PLAN_TABLE, gatewayLane, laneTo, officeFloor, peerPath, stationsFor } from './layout'
import { ReducedMotion, useReducedMotion } from './motion'
import { Office } from './Office'
import { declineBelow, measureRefreshRate } from './quality'

/** Everything that changes with the Crew: who is on the floor, what they are doing, and where tasks travel. */
function CrewFloor({ crew }: { crew: CrewState }) {
  const events = useConsole((state) => state.events)
  const selection = useConsole((state) => state.selection)
  const select = useConsole((state) => state.select)
  const detail = useConsole((state) => state.focus.kind !== 'overview')
  const reduced = useContext(ReducedMotion)
  const stations = useMemo(() => stationsFor(crew.bots), [crew.bots])
  const floor = useMemo(() => officeFloor(crew.bots, stations), [crew.bots, stations])
  const lanes = useMemo(() => new Map([...stations].map(([botId, station]) => [botId, laneTo(station)])), [stations])

  const peer = crew.peers[0]
  const gateway = gatewayStatus(crew)
  const guest = peer ? peerStatus(crew, peer) : null
  const root = rootTask(crew)
  const chips = root ? childTasks(crew, root.id).map((task) => taskActivity(crew, task)) : []
  const isSelected = (botId: string) => selection?.kind === 'bot' && selection.id === botId

  useEffect(() => syncCrowd(rolesFor(crew, stations, floor, selection?.kind === 'bot' ? selection.id : null)))
  useFrame((_, delta) => {
    // A frame after a hidden tab can be seconds long. Nobody takes a step that big.
    stepCrowd(Math.min(delta, 0.1), reduced)
    // This runs after the stations of this frame, so every plate has said where it wants to be.
    settlePlates()
  })

  const flow: Lane[] = crew.bots
    .filter((bot) => bot.role !== 'chief')
    .map((bot) => ({ id: bot.id, curve: lanes.get(bot.id)!, activity: botStatus(crew, bot).activity }))
  if (peer && guest) {
    flow.push({ id: 'gateway', curve: gatewayLane, activity: gateway.activity })
    flow.push({ id: 'peer', curve: peerPath, activity: guest.activity === 'idle' ? gateway.activity : guest.activity })
  }

  return (
    <group>
      <Flow lanes={flow} events={events} crew={crew} stations={stations} />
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
            walkerId={bot.workflow ? undefined : bot.id}
            name={bot.name}
            status={status}
            selected={isSelected(bot.id)}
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
                uniform={bot.role === 'chief' ? palette.ink : palette.denim}
                walkerId={bot.id}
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
            selected={selection?.kind === 'peer'}
            onSelect={() => select({ kind: 'peer', id: peer.id })}
            plateAt={1.85}
            detail={detail}
          >
            <GatewayBody activity={gateway.activity} />
          </Station>
          <Station
            at={PEER_CHIEF}
            walkerId={PEER_CHIEF_ID}
            name="Chief"
            status={{ activity: 'idle', text: 'standing by' }}
            selected={false}
            onSelect={() => select({ kind: 'peer', id: peer.id })}
            plateAt={3.05}
            detail={detail}
          >
            <WalkerBody activity="idle" phase={2.1} uniform={palette.plum} walkerId={PEER_CHIEF_ID} chief />
          </Station>
          <Station
            at={PEER_GUEST}
            walkerId={PEER_GUEST_ID}
            name="Guest bot"
            status={guest}
            selected={false}
            onSelect={() => select({ kind: 'peer', id: peer.id })}
            plateAt={2.38}
            detail={detail}
          >
            <WalkerBody activity={guest.activity} phase={4.4} uniform={palette.plum} walkerId={PEER_GUEST_ID} />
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
  const [refreshRate, setRefreshRate] = useState<number>()
  const sharpest = Math.min(window.devicePixelRatio, 2)

  useEffect(() => {
    let mounted = true
    void measureRefreshRate().then((rate) => mounted && setRefreshRate(rate))
    return () => {
      mounted = false
    }
  }, [])

  // The display is timed first, with nothing drawn, so a slow scene cannot pass for a slow display.
  if (!refreshRate) return null

  return (
    <Canvas
      className="scene"
      flat
      shadows="percentage"
      dpr={1 + (sharpest - 1) * quality}
      camera={{ fov: 30, near: 1, far: 420, position: [-34, 42, 58] }}
      onPointerMissed={() => select(null)}
    >
      <color attach="background" args={[palette.backdrop]} />
      <fog attach="fog" args={[palette.backdrop, 90, 300]} />
      {/* Quality only steps down, so it cannot flip back and forth. */}
      <PerformanceMonitor
        bounds={() => [declineBelow(refreshRate), Infinity]}
        onDecline={() => (quality > 0 ? setQuality(quality - 0.25) : setEffects(false))}
      />
      <hemisphereLight args={['#fffaf0', '#8d8a86', 1.9]} />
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
          <N8AO aoRadius={0.9} distanceFalloff={0.8} intensity={2.2} color="#14161b" halfRes />
          <Bloom mipmapBlur luminanceThreshold={1.05} luminanceSmoothing={0.2} intensity={0.75} radius={0.72} />
          <Vignette offset={0.32} darkness={0.5} />
        </EffectComposer>
      )}
    </Canvas>
  )
}
