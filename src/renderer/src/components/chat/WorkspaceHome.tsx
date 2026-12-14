import * as React from 'react'
import { ChatHomePage } from './ChatHomePage'

/**
 * Global and project-scoped empty states share one composer. Project tools (execution
 * results, Wiki and code graph) now live in the project menu, not a third tab row.
 */
export function WorkspaceHome(): React.JSX.Element {
  return <ChatHomePage />
}
