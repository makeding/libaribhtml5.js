import type {
  AribMediaPlane,
  AribMediaPlaneAdapter,
  AribMediaPlaneUnmountReason,
} from '../media-plane'
import { ExternalMediaHoleController } from './external-media-hole'
import { resolveBroadcastMediaSlot } from './media-slot'

type RuntimeWindow = Window & typeof globalThis

type RuntimeMediaPlaneControllerOptions = {
  target: RuntimeWindow
  adapter?: AribMediaPlaneAdapter
  canUseBroadcastMedia: () => boolean
  installBroadcastObjectApi: (object: HTMLElement) => void
  postRuntime: (event: string, detail?: Record<string, unknown>) => void
}

const mediaObjectSelector =
  '[data-arib-object="video/x-arib2-broadcast"], ' +
  'object[type="video/x-arib2-broadcast"]'

const canvasSampleAttribute = 'data-augma-stage-sample'

const mediaAnimationEvents = [
  'animationstart',
  'animationend',
  'animationcancel',
  'transitionrun',
  'transitionend',
  'transitioncancel',
] as const

/** Owns the document-side media-plane observation and compositor lifecycle. */
export class RuntimeMediaPlaneController {
  private readonly target: RuntimeWindow
  private readonly adapter?: AribMediaPlaneAdapter
  private readonly canUseBroadcastMedia: () => boolean
  private readonly installBroadcastObjectApi: (object: HTMLElement) => void
  private readonly postRuntime: (
    event: string,
    detail?: Record<string, unknown>,
  ) => void

  private readonly mediaObjectIds = new WeakMap<HTMLElement, string>()
  private readonly externalMediaHole: ExternalMediaHoleController
  private readonly resizeObserver: ResizeObserver | null
  private applicationCanvasStyle: HTMLStyleElement | null = null
  private mutationObserver: MutationObserver | null = null

  private nextMediaObjectId = 1
  private activeMediaObject: HTMLElement | null = null
  private lastMediaPlane = ''
  private lastScreenSize = ''
  private lastStageBackgroundColor: string | null = null
  private observedMediaObject: HTMLElement | null = null
  private mediaPlaneFrame: number | null = null
  private observing = false
  private disposed = false

  constructor(options: RuntimeMediaPlaneControllerOptions) {
    this.target = options.target
    this.adapter = options.adapter
    this.canUseBroadcastMedia = options.canUseBroadcastMedia
    this.installBroadcastObjectApi = options.installBroadcastObjectApi
    this.postRuntime = options.postRuntime
    this.externalMediaHole = new ExternalMediaHoleController(this.target)
    this.resizeObserver = typeof this.target.ResizeObserver === 'function'
      ? new this.target.ResizeObserver(this.schedule)
      : null
  }

  /** Install APIs needed by static objects, prepare the canvas, and queue a report. */
  startDocument(): void {
    const object = this.findMediaObject()
    if (object) this.installBroadcastObjectApi(object)
    this.prepareExternalMediaPlaneCanvas()
    this.schedule()
  }

  /** Start document observers after the runtime's installed handshake was sent. */
  startObserving(): void {
    if (this.observing || this.disposed) return
    this.observing = true
    this.mutationObserver = new this.target.MutationObserver(this.schedule)
    this.observeDocumentMutations()
    this.resizeObserver?.observe(this.target.document.documentElement)
    this.target.addEventListener('resize', this.schedule)
    for (const event of mediaAnimationEvents) {
      this.target.document.addEventListener(event, this.schedule, true)
    }
    // Stylesheets may become effective after DOMContentLoaded without a DOM
    // mutation. A captured resource load gives the computed stage one more
    // deduplicated sample when that happens.
    this.target.document.addEventListener('load', this.schedule, true)
    // Synchronize even when the document was already parsed and no mutation follows.
    queueMicrotask(this.schedule)
  }

  readonly schedule = (): void => {
    if (this.disposed || this.mediaPlaneFrame !== null) return
    this.mediaPlaneFrame = this.target.requestAnimationFrame(() => {
      this.mediaPlaneFrame = null
      this.reportMediaPlane()
      if (this.activeMediaAnimation()) this.schedule()
    })
  }

  /**
   * Stop observation, run document-owned cleanup, then restore and unmount the
   * media plane. The cleanup hook preserves the original pagehide ordering.
   */
  dispose(
    reason: Extract<AribMediaPlaneUnmountReason, 'document-unload'>,
    beforeUnmount?: () => void,
  ): void {
    if (this.disposed) return
    this.disposed = true
    if (this.mediaPlaneFrame !== null) this.target.cancelAnimationFrame(this.mediaPlaneFrame)
    this.mediaPlaneFrame = null
    this.mutationObserver?.disconnect()
    this.resizeObserver?.disconnect()
    this.target.removeEventListener('resize', this.schedule)
    this.target.document.removeEventListener('load', this.schedule, true)
    for (const event of mediaAnimationEvents) {
      this.target.document.removeEventListener(event, this.schedule, true)
    }
    this.applicationCanvasStyle?.remove()
    this.applicationCanvasStyle = null
    beforeUnmount?.()
    this.unmountMediaPlane(reason)
  }

  private findMediaObject(): HTMLElement | null {
    return this.canUseBroadcastMedia()
      ? this.target.document.querySelector<HTMLElement>(mediaObjectSelector)
      : null
  }

  private reportStageStyle(): void {
    const backgroundColor = this.withApplicationCanvasBackgrounds(() =>
      this.externalMediaHole.withApplicationBackgrounds(() => {
        const body = this.target.document.body
        const style = this.target.getComputedStyle(body ?? this.target.document.documentElement)
        let applicationBackgroundColor = style.backgroundColor
        const canvasRect = body?.getBoundingClientRect()
        if (canvasRect && canvasRect.width > 0 && canvasRect.height > 0) {
          const tolerance = 1
          for (const element of this.target.document.querySelectorAll<HTMLElement>('body *')) {
            const candidateStyle = this.target.getComputedStyle(element)
            if (candidateStyle.backgroundColor === 'rgba(0, 0, 0, 0)' ||
                candidateStyle.backgroundColor === 'transparent') continue
            const rect = element.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0 ||
                rect.left > canvasRect.left + tolerance ||
                rect.top > canvasRect.top + tolerance ||
                rect.right < canvasRect.right - tolerance ||
                rect.bottom < canvasRect.bottom - tolerance) continue
            // Caption applications commonly put the real black stage in a
            // full-canvas #backscreen while leaving body white.
            applicationBackgroundColor = candidateStyle.backgroundColor
            break
          }
        }
        return applicationBackgroundColor
      }))
    if (backgroundColor === this.lastStageBackgroundColor) return
    this.lastStageBackgroundColor = backgroundColor
    this.postRuntime('stage-style', { backgroundColor })
  }

  private prepareExternalMediaPlaneCanvas(): void {
    if (this.adapter?.renderMode !== 'external') return
    // Pin the child canvas to the receiver's light colour scheme. Otherwise
    // Chromium may paint an opaque iframe canvas inherited from a dark host.
    this.target.document.documentElement.style.setProperty(
      'color-scheme',
      'only light',
      'important',
    )
    if (this.applicationCanvasStyle !== null) return
    // :where keeps the original selector specificity while permitting a
    // background sample without invalidating the entire stylesheet.
    const style = this.target.document.createElement('style')
    style.textContent = `html:where(:not([${canvasSampleAttribute}])), ` +
      `body:where(:not([${canvasSampleAttribute}])) { background: transparent !important; }`
    style.media = 'all'
    ;(this.target.document.head ?? this.target.document.documentElement).append(style)
    this.applicationCanvasStyle = style
  }

  private withApplicationCanvasBackgrounds<T>(callback: () => T): T {
    if (this.applicationCanvasStyle === null) return callback()
    const root = this.target.document.documentElement
    const body = this.target.document.body
    // Own writes must not make the observer schedule an endless resampling loop.
    this.mutationObserver?.disconnect()
    root.setAttribute(canvasSampleAttribute, '')
    body?.setAttribute(canvasSampleAttribute, '')
    try {
      return callback()
    } finally {
      root.removeAttribute(canvasSampleAttribute)
      body?.removeAttribute(canvasSampleAttribute)
      this.observeDocumentMutations()
    }
  }

  private observeDocumentMutations(): void {
    if (!this.observing || this.disposed || this.mutationObserver === null) return
    this.mutationObserver.observe(this.target.document.documentElement, {
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'type',
        'data-arib-object',
        'name',
        'value',
      ],
      childList: true,
      subtree: true,
    })
  }

  private activeMediaAnimation(): boolean {
    const mediaObject = this.activeMediaObject
    if (!mediaObject || typeof this.target.document.getAnimations !== 'function') return false
    return this.target.document.getAnimations().some(animation => {
      if (animation.playState !== 'running') return false
      const animated = (animation.effect as KeyframeEffect | null)?.target
      return animated instanceof this.target.Element && (
        animated === mediaObject ||
        animated.contains(mediaObject) ||
        mediaObject.contains(animated)
      )
    })
  }

  private observeMediaObject(object: HTMLElement | null): void {
    if (object === this.observedMediaObject) return
    if (this.observedMediaObject) this.resizeObserver?.unobserve(this.observedMediaObject)
    this.observedMediaObject = object
    if (object) this.resizeObserver?.observe(object)
  }

  private logicalViewport(): { width: number; height: number } {
    const content = this.target.document
      .querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content ?? ''
    const parseDimension = (name: string): number | null => {
      const value = Number(content.match(new RegExp(`(?:^|[,;])\\s*${name}\\s*=\\s*(\\d+)`, 'i'))?.[1])
      return Number.isSafeInteger(value) && value > 0 ? value : null
    }
    const declaredWidth = parseDimension('width')
    const declaredHeight = parseDimension('height')
    // Some Hybridcast pages declare only width. Keep the receiver display at
    // 16:9 instead of pairing that width with the 4K fallback height.
    const width = declaredWidth ?? (declaredHeight === null ? 3840 : Math.round(declaredHeight * 16 / 9))
    const height = declaredHeight ?? (declaredWidth === null ? 2160 : Math.round(declaredWidth * 9 / 16))
    return { width, height }
  }

  private reportScreenSize(): void {
    const size = this.logicalViewport()
    const message = JSON.stringify(size)
    if (message === this.lastScreenSize) return
    this.lastScreenSize = message
    this.postRuntime('screen-size', size)
  }

  private slotIdFor(object: HTMLElement): string {
    const existing = this.mediaObjectIds.get(object)
    if (existing) return existing
    const slotId = `media-plane-${this.nextMediaObjectId++}`
    this.mediaObjectIds.set(object, slotId)
    return slotId
  }

  private callMediaPlaneAdapter(callback: () => void): void {
    try {
      callback()
    } catch (error) {
      this.postRuntime('error', {
        message: `Media-plane adapter failed: ${String(error)}`,
      })
    }
  }

  private unmountMediaPlane(
    reason: Extract<AribMediaPlaneUnmountReason, 'slot-removed' | 'document-unload'>,
  ): void {
    if (this.activeMediaObject) this.externalMediaHole.set(this.activeMediaObject, false)
    else this.externalMediaHole.restore()
    if (this.adapter) {
      this.callMediaPlaneAdapter(() => this.adapter?.unmountMediaPlane(reason))
    }
    this.activeMediaObject = null
  }

  /** A foreground surface must not cover opaque application dialogs above its slot. */
  private isCoveredByApplication(object: HTMLElement, rect: DOMRect): boolean {
    const document = this.target.document
    if (typeof document.elementsFromPoint !== 'function') return false
    // Browser hit-test order includes stacking contexts. Comparing raw z-index
    // values would incorrectly promote descendants of a lower stacking context.
    const elements = document.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    const slotIndex = elements.indexOf(object)
    if (slotIndex < 0) return false
    for (const element of elements.slice(0, slotIndex)) {
      if (element.contains(object) || object.contains(element)) continue
      const style = this.target.getComputedStyle(element)
      // Only a solid, opaque rectangle can fully occlude the surface. Transparent
      // controls must continue showing the video underneath them.
      if (!style.backgroundColor.startsWith('rgb(') || style.clipPath !== 'none' ||
          style.borderRadius !== '0px') continue
      let opaque = true
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const ancestorStyle = this.target.getComputedStyle(ancestor)
        if (Number(ancestorStyle.opacity) < 1 || ancestorStyle.visibility !== 'visible') {
          opaque = false
          break
        }
      }
      if (!opaque) continue
      const cover = element.getBoundingClientRect()
      if (cover.left <= rect.left && cover.top <= rect.top &&
          cover.right >= rect.right && cover.bottom >= rect.bottom) return true
    }
    return false
  }

  private reportMediaPlane(): void {
    // The HTML application canvas has its own declared logical resolution,
    // even when it does not contain an ARIB broadcast-media object.
    this.reportScreenSize()
    // Temporarily restore receiver-cleared styles so the application remains
    // the source of truth for stage colour even after class/style updates.
    if (this.target.document.readyState !== 'loading') {
      this.reportStageStyle()
    }
    const object = this.findMediaObject()
    if (!object) {
      this.observeMediaObject(null)
      const removedSlotId = this.activeMediaObject
        ? this.slotIdFor(this.activeMediaObject)
        : ''
      if (this.activeMediaObject) this.unmountMediaPlane('slot-removed')
      const screen = this.logicalViewport()
      const plane: AribMediaPlane = {
        slotId: removedSlotId,
        visible: false,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        screenWidth: screen.width,
        screenHeight: screen.height,
        layer: { documentOrder: -1, stackingPath: [] },
      }
      const message = JSON.stringify(plane)
      if (message !== this.lastMediaPlane) {
        this.lastMediaPlane = message
        this.postRuntime('media-plane', plane)
      }
      return
    }

    this.observeMediaObject(object)
    this.installBroadcastObjectApi(object)
    const slot = resolveBroadcastMediaSlot(object)
    const rect = slot.rect
    const style = this.target.getComputedStyle(object)
    const videoSource = object.querySelector<HTMLParamElement>('param[name="video_src"]')?.value
    const audioSource = object.querySelector<HTMLParamElement>('param[name="audio_src"]')?.value
    const screen = this.logicalViewport()
    const stackingPath = this.externalMediaHole.describeStackingPath(object)
    const plane: AribMediaPlane = {
      slotId: this.slotIdFor(object),
      visible: style.display !== 'none' && style.visibility !== 'hidden' &&
        rect.width > 0 && rect.height > 0 &&
        stackingPath.every((entry) => entry.display !== 'none' &&
          entry.visibility !== 'hidden' && entry.opacity > 0),
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      screenWidth: screen.width,
      screenHeight: screen.height,
      videoSource,
      audioSource,
      layer: {
        documentOrder: Array.from(this.target.document.querySelectorAll('*')).indexOf(object),
        stackingPath,
        externalPlacement: slot.element !== object &&
          Number.parseInt(this.target.getComputedStyle(slot.element).zIndex, 10) > 0
          ? 'above-application'
          : 'behind-application',
      },
    }
    // Keep the slot geometry and compositor placement unchanged. Suppress only
    // the external surface while an opaque, higher application panel covers it.
    if (this.adapter?.renderMode === 'external' && plane.visible &&
        plane.layer.externalPlacement === 'above-application' &&
        this.isCoveredByApplication(object, rect)) plane.visible = false
    const message = JSON.stringify(plane)
    if (object !== this.activeMediaObject) {
      if (this.activeMediaObject) this.unmountMediaPlane('slot-removed')
      this.activeMediaObject = object
      if (this.adapter) {
        this.callMediaPlaneAdapter(() => this.adapter?.mountMediaPlane(object, plane))
      }
    } else if (message !== this.lastMediaPlane && this.adapter) {
      this.callMediaPlaneAdapter(() => this.adapter?.updateMediaPlane(object, plane))
    }
    this.externalMediaHole.set(
      object,
      (this.adapter?.renderMode ?? 'external') === 'external',
      plane.layer.externalPlacement !== 'above-application',
    )
    if (message === this.lastMediaPlane) return
    this.lastMediaPlane = message
    this.postRuntime('media-plane', plane)
  }
}
