// V2 adapter for the V1-only @mhsenam/opencode-token-saver@0.4.0 plugin.
// The upstream package exports a V1 plugin function; OpenCode V2 requires a
// definition object with an id and a setup function. This adapter calls the V1
// factory once and registers its hooks/tools on the V2 domains.
import TokenSaver, {
  evictMessages,
  evictionOptionsFromEnv,
  artifactExistsFactory,
  recordEvictFactory,
  configFromEnv,
  ArtifactStore,
} from "./vendor/token-saver-v1.mjs"

const textFromResult = (result) => {
  if (!result) return undefined
  if (typeof result.content === "string") return result.content
  if (Array.isArray(result.content)) {
    const texts = result.content
      .filter((part) => part && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
    if (texts.length > 0) return texts.join("\n")
  }
  if (typeof result.output === "string") return result.output
  return undefined
}

const replaceResultText = (result, text) => {
  if (!result) return result
  if (typeof result.content === "string") return { ...result, content: text }
  if (Array.isArray(result.content)) {
    let replaced = false
    const content = result.content.flatMap((part) => {
      if (part && part.type === "text" && typeof part.text === "string") {
        if (replaced) return []
        replaced = true
        return [{ ...part, text }]
      }
      return [part]
    })
    if (replaced) return { ...result, content }
  }
  if (typeof result.output === "string") return { ...result, output: text }
  return { ...result, content: text }
}

const textFromToolResultPart = (part) => {
  const result = part?.result
  if (!result) return undefined
  if (result.type === "text" && typeof result.value === "string") return result.value
  if (result.type === "content" && Array.isArray(result.value)) {
    const texts = result.value
      .filter((item) => item && item.type === "text" && typeof item.text === "string")
      .map((item) => item.text)
    if (texts.length > 0) return texts.join("\n")
  }
  return undefined
}

const replaceToolResultText = (part, text) => {
  const result = part?.result
  if (!result) return
  if (result.type === "text") {
    result.value = text
    return
  }
  if (result.type === "content" && Array.isArray(result.value)) {
    let replaced = false
    const value = result.value.flatMap((item) => {
      if (item && item.type === "text" && typeof item.text === "string") {
        if (replaced) return []
        replaced = true
        return [{ ...item, text }]
      }
      return [item]
    })
    if (!replaced) value.push({ type: "text", text })
    result.value = value
  }
}

export default {
  id: "token-saver",
  async setup(ctx) {
    const hooks = await TokenSaver()

    // V2 names the shell tool "shell"; the V1 plugin checks for "bash".
    const v1Tool = (tool) => (tool === "shell" ? "bash" : tool)

    const before = hooks["tool.execute.before"]
    if (before) {
      await ctx.tool.hook("execute.before", async (event) => {
        const output = { args: event.input }
        await before(
          { tool: v1Tool(event.tool), sessionID: event.sessionID, callID: event.id },
          output,
        )
        if (output.args !== event.input) event.input = output.args
      })
    }

    const after = hooks["tool.execute.after"]
    if (after) {
      await ctx.tool.hook("execute.after", async (event) => {
        if (event.status !== "completed") return
        const text = textFromResult(event.result)
        if (typeof text !== "string" || text.length === 0) return
        const output = { output: text }
        await after(
          { tool: v1Tool(event.tool), sessionID: event.sessionID, args: event.input },
          output,
        )
        if (output.output !== text) {
          event.result = replaceResultText(event.result, output.output)
        }
      })
    }

    const compacting = hooks["experimental.session.compacting"]
    if (compacting) {
      await ctx.session.hook("compaction", async (event) => {
        const output = { context: [] }
        await compacting({ sessionID: event.sessionID }, output)
        for (const text of output.context) {
          if (typeof text === "string" && text.length > 0) {
            event.system.push({ type: "text", text })
          }
        }
      })
    }

    // V2 request messages use role/content parts; V1 eviction expects session
    // message parts. Adapt each tool result to a V1-like state, run the V1
    // eviction routine, then write any placeholder back to the V2 part.
    const eviction = evictionOptionsFromEnv()
    if (eviction) {
      const store = new ArtifactStore(configFromEnv())
      await ctx.session.hook("context", async (event) => {
        const slots = []
        for (const message of event.messages ?? []) {
          const parts = Array.isArray(message.content)
            ? message.content
            : Array.isArray(message.parts)
              ? message.parts
              : []
          for (const part of parts) {
            if (
              part?.type === "tool" &&
              part.state?.status === "completed" &&
              typeof part.state.output === "string"
            ) {
              const original = part.state.output
              slots.push({
                original,
                pseudo: { type: "tool", sessionID: event.sessionID, state: { status: "completed", output: original } },
                write: (text) => {
                  part.state.output = text
                },
              })
              continue
            }
            if (part?.type === "tool-result") {
              const original = textFromToolResultPart(part)
              if (typeof original !== "string") continue
              slots.push({
                original,
                pseudo: { type: "tool", sessionID: event.sessionID, state: { status: "completed", output: original } },
                write: (text) => replaceToolResultText(part, text),
              })
            }
          }
        }
        if (slots.length === 0) return
        await evictMessages(
          [{ parts: slots.map((slot) => slot.pseudo) }],
          eviction,
          {
            artifactExists: artifactExistsFactory(store.root),
            recordEvict: recordEvictFactory(store.root),
          },
        )
        for (const slot of slots) {
          if (slot.pseudo.state.output !== slot.original) {
            slot.write(slot.pseudo.state.output)
          }
        }
      })
    }

    const tools = hooks.tool
    await ctx.tool.transform((editor) => {
      if (tools?.output_slice) {
        editor.add({
          name: "output_slice",
          description: tools.output_slice.description,
          input: {
            type: "object",
            properties: {
              artifactId: {
                type: "string",
                description: "Artifact ID from the [token-saver] header, e.g. session.<uuid>",
              },
              startLine: {
                type: "integer",
                minimum: 1,
                description: "First line to return (1-based, default 1)",
              },
              maxLines: {
                type: "integer",
                minimum: 1,
                maximum: 1000,
                description: "Maximum lines to return (default 200)",
              },
            },
            required: ["artifactId"],
            additionalProperties: false,
          },
          execute: async (input) => ({ content: await tools.output_slice.execute(input) }),
        })
      }
      if (tools?.stats) {
        editor.add({
          name: "stats",
          description: tools.stats.description,
          input: { type: "object", properties: {}, additionalProperties: false },
          execute: async () => ({ content: await tools.stats.execute({}) }),
        })
      }
    })
  },
}
