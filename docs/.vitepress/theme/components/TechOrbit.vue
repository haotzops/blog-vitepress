<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Icon, loadIcons } from '@iconify/vue'

type StackItem = {
  name: string
  /** Iconify 图标 ID，如 'bi:git' */
  icon: string
  /** 由 buildActiveStacks 填充 */
  size?: number
  radius?: number
  start?: number
}

/**
 * 黄金角（度）：360° * (1 - 1 / φ) ≈ 137.507764°
 * 用于将所有技能图标按斐波那契螺旋均匀铺开成星云阵，互不重叠。
 */
const GOLDEN_ANGLE = 137.507764

/** 所有气泡使用相同的公转周期，整体星云缓慢旋转 */
const ORBIT_DURATION = 48

/** 螺旋星云分布范围：避开中心 156px Logo（半径 78px），向外铺展至 226px */
const SPIRAL_MIN_RADIUS = 114
const SPIRAL_MAX_RADIUS = 226
const ICON_SIZE_INNER = 46
const ICON_SIZE_OUTER = 38

/**
 * 全部 30 个候选技术栈：每次 hover 全部以黄金角螺旋喷出。
 */
const TECH_STACKS: StackItem[] = [
  { name: 'Linux', icon: 'devicon:linux' },
  { name: 'Docker', icon: 'logos:docker-icon' },
  { name: 'Kubernetes', icon: 'logos:kubernetes' },
  { name: 'Go', icon: 'logos:go' },
  { name: 'Grafana', icon: 'logos:grafana' },
  { name: 'GitHub Actions', icon: 'logos:github-actions' },
  { name: 'Argo CD/Rollout', icon: 'logos:argo-icon' },
  { name: 'Cilium', icon: 'selfhst:cilium' },
  { name: 'Helm', icon: 'logos:helm' },
  { name: 'Cloudflare', icon: 'devicon:cloudflare' },
  { name: 'Git', icon: 'bi:git' },
  { name: 'Prometheus', icon: 'logos:prometheus' },
  { name: 'MySQL', icon: 'logos:mysql-icon' },
  { name: 'Aliyun', icon: 'thesvg-color:alibaba-cloud' },
  { name: 'Nginx', icon: 'logos:nginx' },
  { name: 'Terraform', icon: 'logos:terraform-icon' },
  { name: 'Ansible', icon: 'selfhst:ansible' },
  { name: 'Redis', icon: 'logos:redis' },
  { name: 'Vim', icon: 'logos:vim' },
  { name: 'Harbor', icon: 'devicon:harbor' },
  { name: 'VMware', icon: 'selfhst:vmware-workstation-pro' },
  { name: 'Caddy', icon: 'vscode-icons:file-type-caddy' },
  { name: 'GitHub', icon: 'devicon:github' },
  { name: 'GitLab CI/Runner', icon: 'logos:gitlab-icon' },
  { name: 'Loki', icon: 'selfhst:loki' },
  { name: 'ntfy', icon: 'selfhst:ntfy' },
  { name: 'OSS', icon: 'andrsrxn:database' },
  { name: 'OTel Collector', icon: 'selfhst:opentelemetry' },
  { name: 'Tempo', icon: 'selfhst:grafana-tempo' },
  { name: 'WireGuard', icon: 'devicon:wireguard' },
]

onMounted(() => {
  loadIcons(TECH_STACKS.map(item => item.icon))
})

const hovered = ref(false)

/**
 * 将列表按黄金角螺旋映射到极坐标 (start, radius, size)。
 * 使用面积均匀分布 sqrt((i + 0.5) / n)，保证内外圈密度一致不重叠。
 */
function layoutSpiral(items: StackItem[], angleOffset = 0): StackItem[] {
  const total = items.length
  const rMin2 = SPIRAL_MIN_RADIUS * SPIRAL_MIN_RADIUS
  const rMax2 = SPIRAL_MAX_RADIUS * SPIRAL_MAX_RADIUS

  return items.map((item, index) => {
    const progress = (index + 0.5) / total
    const radius = Math.round(Math.sqrt(rMin2 + (rMax2 - rMin2) * progress))
    const size = Math.round(ICON_SIZE_INNER - (ICON_SIZE_INNER - ICON_SIZE_OUTER) * progress)
    const start = angleOffset + index * GOLDEN_ANGLE

    return {
      ...item,
      size,
      radius,
      start,
    }
  })
}

/**
 * 首次 SSR / hydration 保持确定性。
 */
const initialStacks: StackItem[] = layoutSpiral(TECH_STACKS, -90)

const activeStacks = ref<StackItem[]>(initialStacks)

/**
 * 首次 SSR / hydration 保持确定性。
 * 随机 delay 只在浏览器 pointerenter 时生成。
 */
const enterDelays = ref<number[]>(initialStacks.map(() => 0))

function randomInt(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

/** Fisher–Yates 洗牌 */
function shuffle<T>(arr: T[]): T[] {
  const pool = [...arr]
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return pool
}

/**
 * 每次 hover 将全部技能洗牌并加上随机起始角，形成新的黄金角螺旋星云。
 */
function buildActiveStacks(): StackItem[] {
  return layoutSpiral(shuffle(TECH_STACKS), randomInt(0, 359))
}

/**
 * 由内向外波纹式展开：每颗相邻图标间隔 10~18ms（总展开节奏约 400ms）。
 */
function generateEnterDelays() {
  let delay = 0

  enterDelays.value = activeStacks.value.map((_, index) => {
    if (index > 0) {
      delay += randomInt(10, 18)
    }

    return delay
  })
}

/**
 * 防止新气泡瞬间出现：
 * 先替换列表（此时 hovered 仍为 false，新气泡以「收起」状态挂载），
 * 双 rAF 后再置 hovered，保证所有气泡统一从 Logo 中心带过渡喷出。
 */
let pendingHover = false

function handlePointerEnter() {
  pendingHover = true
  activeStacks.value = buildActiveStacks()
  generateEnterDelays()
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (pendingHover) hovered.value = true
    })
  })
}

function handlePointerLeave() {
  pendingHover = false
  hovered.value = false
}
</script>

<template>
  <div
    class="tech-orbit"
    :class="{ 'is-hovered': hovered }"
  >
    <div
      class="orbit-field"
      aria-hidden="true"
    >
      <div
        v-for="(stack, index) in activeStacks"
        :key="stack.name"
        class="orbit-start"
        :style="{
          '--start': `${stack.start}deg`,
          '--enter-delay': `${enterDelays[index]}ms`,
        }"
      >
        <div
          class="orbiter"
          :style="{
            '--orbit-duration': `${ORBIT_DURATION}s`,
          }"
        >
          <div
            class="orbit-position"
            :style="{
              '--radius': `${stack.radius}px`,
            }"
          >
            <div
              class="initial-upright"
              :style="{
                '--start': `${stack.start}deg`,
              }"
            >
              <div
                class="counter-orbit"
                :style="{
                  '--orbit-duration': `${ORBIT_DURATION}s`,
                }"
              >
                <div
                  class="stack-bubble"
                  :style="{
                    '--bubble-size': `${stack.size}px`,
                  }"
                >
                  <Icon
                    :icon="stack.icon"
                    class="stack-icon"
                    :aria-label="stack.name"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div
      class="main-logo"
      @pointerenter="handlePointerEnter"
      @pointerleave="handlePointerLeave"
    >
      <picture>
        <source
          media="(max-width: 639px)"
          srcset="/hero-logo-136.webp"
          type="image/webp"
        >
        <img
          src="/hero-logo.webp"
          alt="haotzops"
          width="180"
          height="180"
          fetchpriority="high"
          draggable="false"
        >
      </picture>
    </div>
  </div>
</template>

<style scoped>
.tech-orbit {
  position: relative;
  width: 352px;
  height: 352px;
  display: grid;
  place-items: center;
  overflow: visible;
  isolation: isolate;
}

.main-logo {
  position: relative;
  z-index: 10;
  width: 156px;
  height: 156px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.main-logo img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  user-select: none;
}

/* 中心 Logo 保持静态：不随 hover 缩放 / 加阴影，避免阴影闪烁 */

.orbit-field {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
}

.orbit-start {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 0;
  height: 0;
  transform: rotate(var(--start));
}

.orbiter {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  animation:
    tech-orbit-rotate
    var(--orbit-duration)
    linear
    infinite;
  animation-play-state: paused;
}

.tech-orbit.is-hovered .orbiter {
  animation-play-state: running;
}

@keyframes tech-orbit-rotate {
  from {
    transform: rotate(0deg);
  }

  to {
    transform: rotate(360deg);
  }
}

.orbit-position {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;

  /* 默认收在 Logo 中心 */
  transform: translateX(0);

  /*
   * mouseleave：逐渐加速吸回中心。
   * 无 overshoot / 无回弹。
   */
  transition:
    transform
    270ms
    cubic-bezier(0.55, 0.05, 0.85, 0.35)
    0ms;

  will-change: transform;
}

.tech-orbit.is-hovered .orbit-position {
  transform: translateX(var(--radius));

  /*
   * hover：高初速度，随后平滑减速。
   * 控制点不越出 0~1，因此不会 overshoot。
   */
  transition:
    transform
    430ms
    cubic-bezier(0.16, 0.72, 0.24, 1)
    var(--enter-delay);
}

.initial-upright {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  transform: rotate(calc(-1 * var(--start)));
}

.counter-orbit {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  animation:
    tech-counter-rotate
    var(--orbit-duration)
    linear
    infinite;
  animation-play-state: paused;
}

.tech-orbit.is-hovered .counter-orbit {
  animation-play-state: running;
}

@keyframes tech-counter-rotate {
  from {
    transform: rotate(0deg);
  }

  to {
    transform: rotate(-360deg);
  }
}

.stack-bubble {
  position: absolute;
  left: 0;
  top: 0;
  width: var(--bubble-size);
  height: var(--bubble-size);

  display: flex;
  align-items: center;
  justify-content: center;

  transform:
    translate(-50%, -50%)
    scale(0.28);

  opacity: 0;

  /* 透明底 icon 弹出，无背景气泡 */
  color: var(--vp-c-text-1);
  padding: 0;
  border-radius: 0;
  background: none;
  border: none;
  box-shadow: none;
  backdrop-filter: none;

  transition:
    transform
    270ms
    cubic-bezier(0.55, 0.05, 0.85, 0.35)
    0ms,
    opacity
    110ms
    linear
    120ms;

  will-change:
    transform,
    opacity;
}

.tech-orbit.is-hovered .stack-bubble {
  transform:
    translate(-50%, -50%)
    scale(1);

  opacity: 1;

  transition:
    transform
    400ms
    cubic-bezier(0.16, 0.72, 0.24, 1)
    var(--enter-delay),
    opacity
    150ms
    ease-out
    var(--enter-delay);
}

.stack-bubble .stack-icon {
  width: 100%;
  height: 100%;
  user-select: none;
}

@media (max-width: 639px) {
  .tech-orbit {
    width: 320px;
    height: 320px;
  }

  .orbit-field {
    transform: scale(0.66);
    transform-origin: center;
  }

  .main-logo {
    width: 136px;
    height: 136px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .orbiter,
  .counter-orbit {
    animation: none;
  }

  .orbit-position,
  .stack-bubble {
    transition-duration: 120ms !important;
    transition-delay: 0ms !important;
  }
}
</style>
