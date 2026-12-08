import { useEffect } from 'react'
import { SAMPLE_GOAL } from './crew/scenario'
import { Hud } from './hud/Hud'
import { OfficeScene } from './scene/OfficeScene'
import { useConsole } from './store'

export function App() {
  const startGoal = useConsole((state) => state.startGoal)

  // The Console opens on the sample goal, so there is something to watch from the first second.
  useEffect(() => {
    void startGoal(SAMPLE_GOAL)
  }, [startGoal])

  return (
    <>
      <main className="stage" aria-label="The Crew's office">
        <OfficeScene />
      </main>
      <Hud />
    </>
  )
}
