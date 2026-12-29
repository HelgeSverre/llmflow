import { SvelteSet } from 'svelte/reactivity'

export interface SpanInput {
  id: string
  parent_id?: string | undefined
  name: string
  start_time: number // ms since trace root (or absolute — both work since we subtract rootStart)
  duration_ms: number | null
  span_type?: string
  [key: string]: unknown
}

export interface SpanRow {
  id: string
  parent_id?: string | undefined
  name: string
  depth: number
  start_time: number
  duration_ms: number | null
  span_type?: string
  error: unknown
  status: unknown
  has_child_error: unknown
  expanded: boolean
  hasChildren: boolean
  xPx: number // left offset within waterfall canvas
  widthPx: number // bar width (min 2px enforced for visibility)
}

interface InternalNode {
  span: SpanInput
  depth: number
  children: InternalNode[]
}

const MIN_BAR_PX = 2

export class TraceViewport {
  #spans = $state.raw<SpanInput[]>([])
  #tree = $state.raw<InternalNode[]>([])
  #rootStart = $state(0)
  #totalDuration = $state(1)
  // SvelteSet (not plain Set) so reactive readers (Svelte templates, effects) recompute
  // when expanded changes. rows + selectedSpan are plain getters rather than $derived
  // fields because $derived runes don't evaluate outside Svelte's compiler context
  // (vitest/jsdom under @sveltejs/vite-plugin-svelte). Behavior is equivalent inside
  // Svelte components since getters are tracked when read in reactive contexts.
  #expanded = new SvelteSet<string>()
  #viewportWidth = $state(0)
  selectedId: string | null = $state(null)

  constructor(spans: SpanInput[]) {
    this.setSpans(spans, true)
  }

  setSpans(spans: SpanInput[], reset = false) {
    const previousIds = new Set(this.#spans.map((span) => span.id))
    this.#spans = spans
    if (spans.length === 0) {
      this.#rootStart = 0
      this.#totalDuration = 1
    } else {
      let minStart = Infinity
      let maxEnd = -Infinity
      for (let i = 0; i < spans.length; i++) {
        const span = spans[i]
        if (span.start_time < minStart) minStart = span.start_time
        const end = span.start_time + (span.duration_ms ?? 0)
        if (end > maxEnd) maxEnd = end
      }
      this.#rootStart = minStart
      this.#totalDuration = Math.max(1, maxEnd - minStart)
    }
    this.#tree = this.#buildTree(spans)
    const ids = new Set(spans.map((span) => span.id))
    if (reset) {
      this.#expanded.clear()
      this.selectedId = null
    }
    for (const id of this.#expanded) {
      if (!ids.has(id)) this.#expanded.delete(id)
    }
    for (const node of this.#walk(this.#tree)) {
      if (node.children.length && (reset || !previousIds.has(node.span.id))) {
        this.#expanded.add(node.span.id)
      }
    }
    if (this.selectedId && !ids.has(this.selectedId)) this.selectedId = null
  }

  get rootStart(): number {
    return this.#rootStart
  }

  get totalDuration(): number {
    return this.#totalDuration
  }

  setViewportWidth(px: number) {
    this.#viewportWidth = px
  }

  expand(id: string) {
    this.#expanded.add(id)
  }
  collapse(id: string) {
    this.#expanded.delete(id)
  }
  toggle(id: string) {
    if (this.#expanded.has(id)) this.collapse(id)
    else this.expand(id)
  }

  select(id: string | null) {
    this.selectedId = id
  }

  get rows(): SpanRow[] {
    const pxPerMs = this.#viewportWidth > 0 ? this.#viewportWidth / this.totalDuration : 0
    const out: SpanRow[] = []
    const root = this.rootStart
    const walk = (node: InternalNode) => {
      const s = node.span
      out.push({
        id: s.id,
        parent_id: s.parent_id,
        name: s.name,
        depth: node.depth,
        start_time: s.start_time,
        duration_ms: s.duration_ms,
        span_type: s.span_type,
        error: s.error,
        status: s.status,
        has_child_error: s.has_child_error,
        hasChildren: node.children.length > 0,
        expanded: this.#expanded.has(s.id),
        xPx: (s.start_time - root) * pxPerMs,
        widthPx: Math.max(MIN_BAR_PX, (s.duration_ms ?? 0) * pxPerMs),
      })
      if (this.#expanded.has(s.id)) {
        for (const c of node.children) walk(c)
      }
    }
    for (const n of this.#tree) walk(n)
    return out
  }

  get selectedSpan(): SpanInput | null {
    if (!this.selectedId) return null
    return this.#spans.find((s) => s.id === this.selectedId) || null
  }

  #buildTree(spans: SpanInput[]): InternalNode[] {
    const byId = new Map<string, InternalNode>()
    for (const span of spans) byId.set(span.id, { span, depth: 0, children: [] })
    const roots: InternalNode[] = []
    for (const node of byId.values()) {
      const pid = node.span.parent_id
      if (pid && pid !== node.span.id && byId.has(pid)) {
        const parent = byId.get(pid)!
        parent.children.push(node)
      } else {
        roots.push(node)
      }
    }
    const visited = new Set<string>()
    const visit = (n: InternalNode, depth: number) => {
      visited.add(n.span.id)
      n.depth = depth
      n.children = n.children.filter((c) => !visited.has(c.span.id))
      n.children.sort((a, b) => a.span.start_time - b.span.start_time)
      for (const c of n.children) {
        if (!visited.has(c.span.id)) visit(c, depth + 1)
      }
    }
    roots.sort((a, b) => a.span.start_time - b.span.start_time)
    for (const r of roots) {
      if (!visited.has(r.span.id)) visit(r, 0)
    }
    if (visited.size < byId.size) {
      const remaining = [...byId.values()]
        .filter((n) => !visited.has(n.span.id))
        .sort((a, b) => a.span.start_time - b.span.start_time)
      for (const node of remaining) {
        if (visited.has(node.span.id)) continue
        const pid = node.span.parent_id
        if (pid && byId.has(pid)) {
          const parent = byId.get(pid)!
          parent.children = parent.children.filter((c) => c !== node)
        }
        roots.push(node)
        visit(node, 0)
      }
      roots.sort((a, b) => a.span.start_time - b.span.start_time)
    }
    return roots
  }

  *#walk(nodes: InternalNode[]): IterableIterator<InternalNode> {
    for (const n of nodes) {
      yield n
      yield* this.#walk(n.children)
    }
  }
}
