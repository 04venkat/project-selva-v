import { createContext, useContext } from 'react'

/** Exit duration. Matches the drawer-out keyframe, so the panel leaves before it unmounts. */
export const DRAWER_EXIT_MS = 200

export const DrawerCloseContext = createContext<() => void>(() => {})

/** Content inside a drawer uses this to close it with the same exit animation as the X button. */
export function useDrawerClose(): () => void {
  return useContext(DrawerCloseContext)
}
