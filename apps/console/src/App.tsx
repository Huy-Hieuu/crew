import { useEffect } from 'react'
import { SAMPLE_GOAL } from './crew/scenario'
import { Hud } from './hud/Hud'
import { useRoute } from './route'
import { OfficeScene } from './scene/OfficeScene'
import { useConsole } from './store'
import { TaskPage } from './tasks/TaskPage'

export function App() {
  const startGoal = useConsole((state) => state.startGoal)
  const route = useRoute()

  // The Console opens on the sample goal, so there is something to watch from the first second.
  // The simulated Crew keeps running while the task page is open, so the office is where it was on the way back.
  useEffect(() => {
    void startGoal(SAMPLE_GOAL)
  }, [startGoal])

  if (route.view === 'tasks') return <TaskPage route={route} />

  return (
    <>
      <main className="stage" aria-label="The Crew's office">
        <OfficeScene />
      </main>
      <Hud />
    </>
  )
}
