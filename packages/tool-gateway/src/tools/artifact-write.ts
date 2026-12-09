// artifact.write: store a text artifact for the run's task (risk class "write inside the Crew").
import { z } from 'zod'
import { ToolError, type ToolOutput } from './tool.ts'

export const ARTIFACT_WRITE = Object.freeze({ id: 'artifact.write', mcpName: 'artifact_write' })

/** Where the Tool Gateway stores artifacts; P1-12 backs it with the storage package. */
export interface ArtifactSink {
  write(runId: string, input: { name: string; media_type: string; content: string }): { artifact_id: string }
}

export const artifactWriteInput = z.object({
  name: z.string().min(1).max(200).describe('File name of the artifact, such as report.md'),
  media_type: z
    .string()
    .regex(/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(\s*;.*)?$/, 'must be a media type such as text/markdown')
    .describe('Media type of the content, such as text/markdown'),
  content: z.string().describe('The full text of the artifact'),
})

export function artifactWrite(
  sink: ArtifactSink,
  runId: string,
  input: z.infer<typeof artifactWriteInput>,
): ToolOutput {
  let artifactId: string
  try {
    artifactId = sink.write(runId, {
      name: input.name,
      media_type: input.media_type,
      content: input.content,
    }).artifact_id
  } catch {
    throw new ToolError('artifact_write_failed', `The artifact ${input.name} could not be stored`)
  }
  return {
    source: 'Crew artifact store',
    what: 'artifact.write result',
    content: `Stored artifact ${input.name} as ${artifactId}.\nartifact_id: ${artifactId}`,
    structured: { artifact_id: artifactId },
  }
}
