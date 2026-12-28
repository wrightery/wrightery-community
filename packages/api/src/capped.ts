/** The body, or undefined when it is larger than `max` bytes (read no further than that). */
export async function capped(request: Request, max: number) {
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) { await reader.cancel(); return }
    parts.push(value)
  }
  const audio = new Uint8Array(size)
  let at = 0
  for (const part of parts) { audio.set(part, at); at += part.byteLength }
  return audio
}
