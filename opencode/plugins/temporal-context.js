const marker = "<runtime-time-context>"
const localClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "longOffset",
})

function localTime(ms) {
  const p = Object.fromEntries(localClock.formatToParts(ms).map((part) => [part.type, part.value]))
  return p.year + "-" + p.month + "-" + p.day + " " + p.hour + ":" + p.minute + ":" +
    p.second + " " + p.timeZoneName + " (Asia/Ho_Chi_Minh)"
}

function timestamp(value) {
  if (typeof value === "number") return value
  if (typeof value === "string") return Date.parse(value)
  return NaN
}

function duration(ms) {
  if (ms < 1000) return ms === 0 ? "0s" : "<1s"
  const seconds = Math.floor(ms / 1000)
  const parts = [
    [Math.floor(seconds / 86400), "d"],
    [Math.floor((seconds % 86400) / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "m"],
    [seconds % 60, "s"],
  ]
  return parts.filter(([value]) => value > 0).map(([value, unit]) => value + unit).join(" ")
}

function comparableKey(tool) {
  const input = tool.state.input
  if (!input || typeof input !== "object") return undefined
  const args = tool.name === "shell"
    ? { command: input.command, workdir: input.workdir ?? input.cwd }
    : input
  if (tool.name === "shell" && typeof args.command !== "string") return undefined
  return JSON.stringify(args, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))
  })
}

export function timeContext(history, now = Date.now()) {
  const lines = [marker, "Current time: " + localTime(now) + "."]
  const userIndex = history.findLastIndex((message) => message.type === "user")
  const userAt = timestamp(history[userIndex]?.time?.created)
  if (Number.isFinite(userAt) && userAt <= now) {
    lines.push("This request: " + duration(now - userAt) + " elapsed (wall time since receipt).")
    const earlier = history.slice(0, userIndex)
    const previousUser = timestamp(earlier.findLast((message) => message.type === "user")?.time?.created)
    const previousIdle = timestamp(earlier.findLast((message) => message.type === "idle")?.time?.created)
    if (Number.isFinite(previousUser) && previousUser <= userAt) {
      lines.push("Previous user message: " + duration(userAt - previousUser) + " before this request.")
    }
    if (Number.isFinite(previousIdle) && previousIdle <= userAt &&
        (!Number.isFinite(previousUser) || previousIdle >= previousUser)) {
      lines.push("Idle gap before this request: " + duration(userAt - previousIdle) + ".")
    }
  }

  const tools = []
  for (const message of history) {
    if (message.type !== "assistant") continue
    for (const tool of message.content ?? []) {
      if (tool.type !== "tool" || !["completed", "error"].includes(tool.state?.status)) continue
      const ran = timestamp(tool.time?.ran)
      const completed = timestamp(tool.time?.completed)
      if (Number.isFinite(ran) && ran <= completed && completed <= now) {
        tools.push({ tool, ran, completed })
      }
    }
  }
  tools.sort((a, b) => b.completed - a.completed)
  const latest = tools.shift()
  if (latest) {
    const name = /^[a-zA-Z0-9_.:-]+$/.test(latest.tool.name) ? latest.tool.name : "tool"
    const status = latest.tool.state.status === "error" ? "failed" : "completed"
    lines.push("Last tool: " + name + " " + status + " in " + duration(latest.completed - latest.ran) +
      " (" + duration(now - latest.completed) + " ago).")
    const key = comparableKey(latest.tool)
    const previous = key !== undefined && tools.find(({ tool }) =>
      tool.name === latest.tool.name && tool.state.status === latest.tool.state.status && comparableKey(tool) === key,
    )
    if (previous) lines.push("Previous comparable run: " + duration(previous.completed - previous.ran) + ".")
  }
  lines.push("Use measured intervals for time claims. Judge speed against comparable work or a user-supplied deadline.", "</runtime-time-context>")
  return lines.join("\n")
}

export default {
  id: "user.temporal-context",
  async setup(ctx) {
    const dateFmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
    const hook = await ctx.session.hook("context", async (event) => {
      if (!Array.isArray(event?.system)) return
      if (event.system.some((p) => p && typeof p.text === "string" && p.text.startsWith("## Date"))) return
      const date = dateFmt.format(new Date())
      // Stable within a day and appended consistently on every request so the cached prefix survives.
      event.system.push({
        type: "text",
        text: "## Date\nCurrent date: " + date + " (Asia/Ho_Chi_Minh). Use it for time-sensitive claims; do not ask the user for today's date.",
      })
    })
    return () => hook.dispose()
  },
}
