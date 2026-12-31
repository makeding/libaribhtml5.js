import assert from 'node:assert/strict'
import { register } from 'node:module'

import {
  FakeElement,
  append,
  createFakeMediaPlaneWindow,
  inlineStyleSnapshot,
  rect,
} from './helpers/media-plane-fake-dom.mjs'

/**
 * Reusable behavioral contract for the production external-media-hole
 * controller. Keeping the factory boundary makes every case independent.
 *
 * Expected controller surface:
 *   create(target) -> {
 *     set(object, enabled),
 *     restore(),
 *     describeStackingPath(object),
 *   }
 */
export function runExternalMediaHoleContract(create) {
  preservesInlineValuesAndPriorities(create)
  preservesApplicationUpdatesWhileTheHoleIsActive(create)
  repeatedEnableKeepsFirstSnapshot(create)
  switchingObjectsRestoresThePreviousHole(create)
  restoreReturnsEveryTrackedElement(create)
}

export const externalMediaHoleCharacterizationCases = Object.freeze([
  'preserves inline values and priorities',
  'preserves application updates while the hole is active',
  'repeated enable keeps the first snapshot',
  'switching objects restores the previous hole',
  'restore returns every tracked element',
])

function mediaScene() {
  const { target, document } = createFakeMediaPlaneWindow()
  const wrapper = new FakeElement({
    id: 'video-wrapper',
    box: rect(100, 200, 1280, 720),
    style: { opacity: { value: '0.6', priority: 'important' } },
    computed: { opacity: '0.6', backgroundColor: 'rgb(10, 20, 30)' },
  })
  const object = new FakeElement({
    tagName: 'object',
    id: 'video-object',
    box: rect(100, 200, 1280, 720),
    style: { opacity: '0.75' },
    computed: { opacity: '0.75' },
    attributes: ['width', 'height'],
  })
  const overlay = new FakeElement({
    id: 'covering-background',
    box: rect(0, 0, 3840, 2160),
    style: {
      'background-color': { value: 'rgb(1, 2, 3)', priority: 'important' },
      'background-image': { value: 'url(stage.png)', priority: '' },
    },
    computed: {
      backgroundColor: 'rgb(1, 2, 3)',
      backgroundImage: 'url(stage.png)',
    },
  })
  append(wrapper, object)
  append(document.body, wrapper, overlay)
  return { target, document, wrapper, object, overlay }
}

function preservesInlineValuesAndPriorities(create) {
  const scene = mediaScene()
  const controller = create(scene.target)
  const wrapperBefore = inlineStyleSnapshot(scene.wrapper, 'opacity', 'background-color')
  const objectBefore = inlineStyleSnapshot(scene.object, 'opacity')
  const overlayBefore = inlineStyleSnapshot(
    scene.overlay,
    'background-color',
    'background-image',
  )

  controller.set(scene.object, true)
  assert.deepEqual(inlineStyleSnapshot(scene.wrapper, 'opacity').opacity, {
    value: '0', priority: 'important',
  })
  assert.deepEqual(inlineStyleSnapshot(scene.object, 'opacity').opacity, {
    value: '0', priority: 'important',
  })
  assert.deepEqual(inlineStyleSnapshot(scene.overlay, 'background-color')['background-color'], {
    value: 'transparent', priority: 'important',
  })
  assert.deepEqual(inlineStyleSnapshot(scene.overlay, 'background-image')['background-image'], {
    value: 'none', priority: 'important',
  })
  assert.deepEqual(
    controller.describeStackingPath(scene.object).map(entry => entry.opacity),
    [1, 1, 0.6, 0.75],
    'stacking report must retain pre-hole opacity',
  )

  controller.set(scene.object, false)
  assert.deepEqual(inlineStyleSnapshot(scene.wrapper, 'opacity', 'background-color'), wrapperBefore)
  assert.deepEqual(inlineStyleSnapshot(scene.object, 'opacity'), objectBefore)
  assert.deepEqual(
    inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image'),
    overlayBefore,
  )
}

function repeatedEnableKeepsFirstSnapshot(create) {
  const scene = mediaScene()
  const controller = create(scene.target)
  const before = inlineStyleSnapshot(scene.wrapper, 'opacity')

  controller.set(scene.object, true)
  controller.set(scene.object, true)
  controller.set(scene.object, false)

  assert.deepEqual(inlineStyleSnapshot(scene.wrapper, 'opacity'), before)
}

function preservesApplicationUpdatesWhileTheHoleIsActive(create) {
  const scene = mediaScene()
  const controller = create(scene.target)

  controller.set(scene.object, true)
  scene.overlay.style.setProperty('background-color', 'rgb(9, 8, 7)')
  controller.withApplicationBackgrounds(() => {
    assert.equal(scene.target.getComputedStyle(scene.overlay).backgroundColor, 'rgb(9, 8, 7)')
    assert.equal(scene.target.getComputedStyle(scene.overlay).backgroundImage, 'url(stage.png)')
  })
  assert.deepEqual(inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image'), {
    'background-color': { value: 'transparent', priority: 'important' },
    'background-image': { value: 'none', priority: 'important' },
  })

  scene.overlay.style.setProperty('background-color', 'rgb(6, 5, 4)')
  controller.restore()
  assert.deepEqual(inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image'), {
    'background-color': { value: 'rgb(6, 5, 4)', priority: '' },
    'background-image': { value: 'url(stage.png)', priority: '' },
  })
}

function switchingObjectsRestoresThePreviousHole(create) {
  const scene = mediaScene()
  const secondWrapper = new FakeElement({
    id: 'second-wrapper',
    box: rect(1600, 200, 960, 540),
    style: { opacity: '0.4' },
    computed: { opacity: '0.4' },
  })
  const secondObject = new FakeElement({
    tagName: 'object',
    id: 'second-object',
    box: rect(1600, 200, 960, 540),
    style: { opacity: '0.5' },
    computed: { opacity: '0.5' },
    attributes: ['width', 'height'],
  })
  append(secondWrapper, secondObject)
  append(scene.document.body, secondWrapper)
  const controller = create(scene.target)

  controller.set(scene.object, true)
  controller.set(secondObject, true)

  assert.equal(scene.object.style.getPropertyValue('opacity'), '0.75')
  assert.equal(scene.wrapper.style.getPropertyValue('opacity'), '0.6')
  assert.equal(secondObject.style.getPropertyValue('opacity'), '0')
  assert.equal(secondWrapper.style.getPropertyValue('opacity'), '0')
}

function restoreReturnsEveryTrackedElement(create) {
  const scene = mediaScene()
  const controller = create(scene.target)
  const before = {
    wrapper: inlineStyleSnapshot(scene.wrapper, 'opacity'),
    object: inlineStyleSnapshot(scene.object, 'opacity'),
    overlay: inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image'),
  }

  controller.set(scene.object, true)
  controller.restore()

  assert.deepEqual(inlineStyleSnapshot(scene.wrapper, 'opacity'), before.wrapper)
  assert.deepEqual(inlineStyleSnapshot(scene.object, 'opacity'), before.object)
  assert.deepEqual(
    inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image'),
    before.overlay,
  )
}

function runtimeScene(RuntimeMediaPlaneController) {
  const scene = mediaScene()
  const runtimeEvents = []
  const adapterEvents = []
  const installedObjects = []
  const adapter = {
    renderMode: 'external',
    mountMediaPlane(object, plane) {
      adapterEvents.push({ type: 'mount', object, plane })
    },
    updateMediaPlane(object, plane) {
      adapterEvents.push({ type: 'update', object, plane })
    },
    unmountMediaPlane(reason) {
      adapterEvents.push({ type: 'unmount', reason })
    },
  }
  const controller = new RuntimeMediaPlaneController({
    target: scene.target,
    adapter,
    canUseBroadcastMedia: () => true,
    installBroadcastObjectApi: object => installedObjects.push(object),
    postRuntime: (event, detail = {}) => runtimeEvents.push({ event, detail }),
  })
  return { ...scene, controller, adapter, runtimeEvents, adapterEvents, installedObjects }
}

async function runRuntimeMediaPlaneControllerContract(RuntimeMediaPlaneController) {
  {
    const scene = runtimeScene(RuntimeMediaPlaneController)
    scene.wrapper.computed.zIndex = '10'
    scene.overlay.computed.clipPath = 'none'
    scene.overlay.computed.borderRadius = '0px'
    let panelOpen = false
    scene.document.elementsFromPoint = () => panelOpen
      ? [scene.overlay, scene.object, scene.wrapper, scene.document.body]
      : [scene.object, scene.wrapper, scene.overlay, scene.document.body]
    scene.controller.startDocument()
    scene.target.flushAnimationFrames(16)
    const original = scene.adapterEvents.at(-1).plane
    assert.equal(original.visible, true)
    panelOpen = true
    scene.controller.schedule()
    scene.target.flushAnimationFrames(32)
    assert.deepEqual(scene.adapterEvents.at(-1).plane, { ...original, visible: false },
      'a higher opaque panel covering the complete slot must occlude external video')
    scene.overlay.computed.opacity = '0.5'
    scene.controller.schedule()
    scene.target.flushAnimationFrames(48)
    assert.equal(scene.adapterEvents.at(-1).plane.visible, true,
      'a translucent panel must not suppress the complete video')
    scene.overlay.computed.opacity = '1'
    panelOpen = false
    scene.controller.schedule()
    scene.target.flushAnimationFrames(64)
    assert.deepEqual(scene.adapterEvents.at(-1).plane, original,
      'closing the panel restores the exact original media plane')
    scene.controller.dispose('document-unload')
  }

  {
    const scene = runtimeScene(RuntimeMediaPlaneController)
    const original = inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image')
    scene.wrapper.computed.zIndex = '10'
    scene.controller.startDocument()
    scene.target.flushAnimationFrames(16)
    assert.equal(scene.adapterEvents.at(-1).plane.layer.externalPlacement, 'above-application')
    assert.deepEqual(inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image'), original,
      'foreground slots must preserve application backgrounds')
    assert.equal(scene.object.style.getPropertyValue('opacity'), '0')
    assert.equal(scene.wrapper.style.getPropertyValue('opacity'), '0')

    scene.wrapper.computed.zIndex = 'auto'
    scene.controller.schedule()
    scene.target.flushAnimationFrames(32)
    assert.equal(scene.overlay.style.getPropertyValue('background-color'), 'transparent')

    scene.wrapper.computed.zIndex = '10'
    scene.controller.schedule()
    scene.target.flushAnimationFrames(48)
    assert.deepEqual(inlineStyleSnapshot(scene.overlay, 'background-color', 'background-image'), original,
      'returning to foreground must restore a previously cleared background')
    scene.controller.dispose('document-unload')
  }

  {
    const scene = runtimeScene(RuntimeMediaPlaneController)
    const querySelector = scene.document.querySelector.bind(scene.document)
    scene.document.querySelector = selector => selector === 'meta[name="viewport"]'
      ? { content: 'width=980' }
      : querySelector(selector)
    scene.controller.startDocument()
    scene.controller.schedule()
    scene.controller.schedule()
    assert.equal(scene.target.pendingAnimationFrames(), 1, 'RAF requests must coalesce')
    assert.deepEqual(scene.runtimeEvents, [], 'reports must wait for the animation frame')

    scene.target.flushAnimationFrames(16)
    assert.deepEqual(
      scene.runtimeEvents.map(entry => entry.event),
      ['screen-size', 'stage-style', 'media-plane'],
      'the first frame must report its declared canvas before sampling the media plane',
    )
    assert.deepEqual(scene.runtimeEvents[0].detail, { width: 980, height: 551 })
    assert.equal(scene.runtimeEvents[1].detail.backgroundColor, 'rgb(1, 2, 3)')
    assert.equal(scene.target.pendingAnimationFrames(), 0, 'an idle plane must not poll forever')
  }

  {
    const scene = runtimeScene(RuntimeMediaPlaneController)
    scene.overlay.box = rect(0, 0, 0, 0)
    scene.document.body.computed.backgroundColor = 'rgb(255, 255, 255)'
    scene.controller.startObserving()
    scene.controller.startDocument()

    assert.equal(
      scene.document.body.style.getPropertyValue('background'),
      '',
      'external canvas preparation must not overwrite application body styles',
    )
    const canvasStyle = scene.document.head.children.find(element => element.tagName === 'STYLE')
    assert.equal(canvasStyle?.textContent, 'html:where(:not([data-augma-stage-sample])), body:where(:not([data-augma-stage-sample])) { background: transparent !important; }')
    assert.equal(canvasStyle?.media, 'all')

    scene.target.flushAnimationFrames(16)
    assert.equal(scene.runtimeEvents[1].event, 'stage-style')
    assert.equal(scene.runtimeEvents[1].detail.backgroundColor, 'rgb(255, 255, 255)')
    assert.equal(canvasStyle?.media, 'all', 'the transparent canvas must be restored after sampling')

    scene.document.body.computed.backgroundColor = 'rgb(0, 0, 0)'
    scene.target.mutationObservers[0].trigger([{
      type: 'attributes',
      target: scene.document.body,
      attributeName: 'class',
    }])
    scene.target.flushAnimationFrames(32)
    assert.deepEqual(
      scene.runtimeEvents
        .filter(entry => entry.event === 'stage-style')
        .map(entry => entry.detail.backgroundColor),
      ['rgb(255, 255, 255)', 'rgb(0, 0, 0)'],
      'class-driven application background changes must be resampled and reported',
    )
    assert.equal(canvasStyle?.media, 'all')

    scene.document.body.computed.backgroundColor = 'rgb(4, 5, 6)'
    scene.target.resizeObservers[0].trigger([])
    scene.target.flushAnimationFrames(40)
    assert.equal(
      scene.runtimeEvents.filter(entry => entry.event === 'stage-style').at(-1).detail.backgroundColor,
      'rgb(4, 5, 6)',
      'non-mutation schedules must also resample the computed stage style',
    )
    scene.controller.dispose('document-unload')
    assert.equal(
      scene.document.head.children.includes(canvasStyle),
      false,
      'disposing the runtime must remove its canvas override stylesheet',
    )
  }

  {
    const scene = runtimeScene(RuntimeMediaPlaneController)
    const animation = {
      playState: 'running',
      effect: { target: scene.object },
    }
    scene.document.animations = [animation]
    scene.controller.schedule()
    scene.target.flushAnimationFrames(16)
    assert.equal(
      scene.target.pendingAnimationFrames(),
      1,
      'a running animation which affects the media object must schedule another frame',
    )

    animation.playState = 'finished'
    scene.target.flushAnimationFrames(32)
    assert.equal(
      scene.target.pendingAnimationFrames(),
      0,
      'polling must stop as soon as the relevant animation stops',
    )
  }

  {
    const scene = runtimeScene(RuntimeMediaPlaneController)
    scene.controller.startObserving()
    assert.equal(scene.target.pendingAnimationFrames(), 0)
    assert.deepEqual(scene.runtimeEvents, [], 'observer setup must not synchronously report')
    await Promise.resolve()
    assert.equal(scene.target.pendingAnimationFrames(), 1, 'observer startup queues one deferred RAF')
    assert.deepEqual(scene.runtimeEvents, [], 'the deferred RAF still owns the first report')
    scene.controller.dispose('document-unload')
  }

  {
    const scene = runtimeScene(RuntimeMediaPlaneController)
    scene.controller.schedule()
    scene.target.flushAnimationFrames(16)
    assert.equal(scene.adapterEvents[0].type, 'mount')
    const beforeRestore = inlineStyleSnapshot(scene.object, 'opacity')
    assert.equal(beforeRestore.opacity.value, '0')

    scene.controller.schedule()
    assert.equal(scene.target.pendingAnimationFrames(), 1)
    const disposalOrder = []
    const unmount = scene.adapter.unmountMediaPlane
    scene.adapter.unmountMediaPlane = reason => {
      disposalOrder.push('adapter-unmount')
      unmount.call(scene.adapter, reason)
    }
    scene.controller.dispose('document-unload', () => disposalOrder.push('before-unmount'))

    assert.equal(scene.target.pendingAnimationFrames(), 0, 'dispose must cancel an outstanding RAF')
    assert.deepEqual(disposalOrder, ['before-unmount', 'adapter-unmount'])
    assert.deepEqual(inlineStyleSnapshot(scene.object, 'opacity').opacity, {
      value: '0.75', priority: '',
    })
    scene.target.flushAnimationFrames(32)
    assert.deepEqual(
      scene.runtimeEvents.map(entry => entry.event),
      ['screen-size', 'stage-style', 'media-plane'],
      'a cancelled frame must not report after disposal',
    )
  }
}

// Source modules use extensionless imports for Vite. Keep the production files
// unchanged while making this direct Node/strip-types test resolve them.
register(new URL('./helpers/test-typescript-resolver.mjs', import.meta.url))

const { ExternalMediaHoleController } = await import(
  '../src/runtime/external-media-hole.ts'
)
const { RuntimeMediaPlaneController } = await import(
  '../src/runtime/media-plane-runtime.ts'
)
runExternalMediaHoleContract(target => new ExternalMediaHoleController(target))
await runRuntimeMediaPlaneControllerContract(RuntimeMediaPlaneController)
console.log('external media-hole and runtime media-plane characterization tests passed')
