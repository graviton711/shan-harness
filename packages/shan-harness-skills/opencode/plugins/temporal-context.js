export default {
  id: "user.temporal-context",
  async setup(ctx) {
    const timeZone = process.env.SHAN_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
    const dateFmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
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
        text: `## Date\nCurrent date: ${date} (${timeZone}). Use it for time-sensitive claims; do not ask the user for today's date.`,
      })
    })
    return () => hook.dispose()
  },
}
