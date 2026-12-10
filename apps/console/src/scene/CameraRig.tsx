import { CameraControls } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import { Box3, MathUtils, Vector3, type PerspectiveCamera } from 'three'
import { hudInsets } from '../hud/metrics'
import { useConsole } from '../store'
import { shotFor, stationsFor, type Shot } from './layout'

const UP = new Vector3(0, 1, 0)

/** The camera position that keeps every point of the shot inside the free part of the window. */
function poseFor(shot: Shot, camera: PerspectiveCamera, aspect: number, freeW: number, freeH: number) {
  const azimuth = MathUtils.degToRad(shot.azimuth)
  const elevation = MathUtils.degToRad(shot.elevation)
  const target = new Box3().setFromPoints(shot.points).getCenter(new Vector3())
  const back = new Vector3(
    Math.sin(azimuth) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(azimuth) * Math.cos(elevation),
  )
  const forward = back.clone().negate()
  const right = forward.clone().cross(UP).normalize()
  const up = right.clone().cross(forward)
  const tanV = Math.tan(MathUtils.degToRad(camera.fov) / 2)
  const tanH = tanV * aspect

  let distance = 0
  const offset = new Vector3()
  // Near points look bigger than far ones, so the box centre is not the picture centre.
  // Each pass measures the picture and slides the target to its middle.
  for (let pass = 0; pass < 4; pass++) {
    distance = 0
    for (const point of shot.points) {
      offset.copy(point).sub(target)
      const depth = offset.dot(forward)
      distance = Math.max(
        distance,
        Math.abs(offset.dot(right)) / (tanH * freeW) - depth,
        Math.abs(offset.dot(up)) / (tanV * freeH) - depth,
      )
    }
    let left = Infinity
    let rightmost = -Infinity
    let bottom = Infinity
    let top = -Infinity
    for (const point of shot.points) {
      offset.copy(point).sub(target)
      const depth = distance + offset.dot(forward)
      const x = offset.dot(right) / depth
      const y = offset.dot(up) / depth
      left = Math.min(left, x)
      rightmost = Math.max(rightmost, x)
      bottom = Math.min(bottom, y)
      top = Math.max(top, y)
    }
    target
      .addScaledVector(right, ((left + rightmost) / 2) * distance)
      .addScaledVector(up, ((bottom + top) / 2) * distance)
  }
  return { position: target.clone().addScaledVector(back, distance), target }
}

/** Moves the camera to the current focus, and keeps the scene centred in the space the HUD leaves free. */
export function CameraRig({ reducedMotion }: { reducedMotion: boolean }) {
  const controls = useRef<CameraControls>(null)
  const camera = useThree((state) => state.camera) as PerspectiveCamera
  const size = useThree((state) => state.size)
  const focus = useConsole((state) => state.focus)
  const bots = useConsole((state) => state.crew?.bots)
  const stations = useMemo(() => stationsFor(bots ?? []), [bots])
  const arrived = useRef(false)

  // Depend on the focused station only, so a new bot elsewhere does not pull the camera back.
  const station = focus.kind === 'bot' ? stations.get(focus.id) : undefined
  const shot = useMemo(() => shotFor(focus, station), [focus, station])
  const closeUp = focus.kind !== 'overview'

  useEffect(() => {
    const hud = hudInsets(size.width, size.height)
    const insets = hudInsets(size.width, size.height, closeUp)
    // A close-up stays out of the band where the scene fades out. The same band is left free on the opposite side,
    // so the middle of the picture is the same in every shot and nothing jumps when the focus changes.
    const freeW = (size.width - hud.left - hud.right - 2 * (insets.left - hud.left)) / size.width
    const freeH = (size.height - hud.top - hud.bottom - 2 * (insets.bottom - hud.bottom)) / size.height
    // Shift the principal point to the middle of the free area instead of the middle of the window.
    camera.setViewOffset(
      size.width,
      size.height,
      (hud.right - hud.left) / 2,
      (hud.bottom - hud.top) / 2,
      size.width,
      size.height,
    )
    const rig = controls.current
    if (!rig) return
    const { position, target } = poseFor(shot, camera, size.width / size.height, freeW, freeH)
    if (!arrived.current && !reducedMotion) {
      // The one entrance: start a little further out and settle in.
      const far = position.clone().sub(target).multiplyScalar(1.28).add(target)
      void rig.setLookAt(far.x, far.y, far.z, target.x, target.y, target.z, false)
    }
    arrived.current = true
    void rig.setLookAt(position.x, position.y, position.z, target.x, target.y, target.z, !reducedMotion)
  }, [shot, closeUp, size, camera, reducedMotion])

  return (
    <CameraControls
      ref={controls}
      makeDefault
      smoothTime={0.55}
      minDistance={9}
      maxDistance={170}
      minPolarAngle={0.35}
      maxPolarAngle={1.3}
    />
  )
}
