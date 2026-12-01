export function canCreateMapContext() {
  try {
    const canvas = document.createElement('canvas')
    // Match the context MapLibre requests, including allowing software rendering.
    const context = canvas.getContext('webgl2', {
      alpha: true,
      depth: true,
      stencil: true,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: false,
    })
    if (!context || context.isContextLost()) return false
    context.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch {
    return false
  }
}
