import { useEffect, useCallback } from 'react'
import { Terminal } from 'xterm'
import { useThemeStore } from '../stores/themeStore'

/**
 * Hook to synchronize terminal theme with the global theme store.
 * Call this in components that create Terminal instances.
 */
export function useTerminalTheme(terminalInstance: Terminal | null) {
  const getTerminalOptions = useThemeStore(state => state.getTerminalOptions)

  const applyTheme = useCallback(() => {
    if (!terminalInstance) return

    terminalInstance.options = getTerminalOptions()
  }, [terminalInstance, getTerminalOptions])

  useEffect(() => {
    // Apply initial theme
    applyTheme()

    // Listen for theme changes
    const handleThemeChange = () => {
      applyTheme()
    }

    window.addEventListener('theme-changed', handleThemeChange)

    return () => {
      window.removeEventListener('theme-changed', handleThemeChange)
    }
  }, [applyTheme])

  return { applyTheme }
}

/**
 * Get current terminal theme colors (for use outside React components)
 */
export function getCurrentTerminalTheme() {
  return useThemeStore.getState().getTerminalTheme()
}
