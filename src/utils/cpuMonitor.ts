import fs from 'fs'
import os from 'os'

export interface CpuSampleResult {
  cpuUsage: string
  processCpuUsage: string
}

export interface MemoryStatsResult {
  totalMemory: number
  freeMemory: number
  processRss: number
  systemMemoryUsage: string
  processMemoryUsage: string
}

export interface CpuMonitorDeps {
  cpus?: () => os.CpuInfo[]
  cpuUsage?: () => NodeJS.CpuUsage
  hrtimeNs?: () => bigint
  minIntervalMs?: number
  platform?: NodeJS.Platform
  readFile?: (filePath: string) => string | null
}

export interface MemoryStatsDeps {
  totalmem?: () => number
  freemem?: () => number
  rss?: () => number
  platform?: NodeJS.Platform
  readFile?: (filePath: string) => string | null
}

interface SystemCpuSample {
  idle: number
  total: number
}

interface ProcessCpuSample {
  cpu: NodeJS.CpuUsage
  timeNs: bigint
}

const defaultReadFile = (filePath: string): string | null => {
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

const clampPercentage = (value: number): number => {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

const parsePositiveInt = (raw: string | null): number | null => {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const num = Number(trimmed)
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

const readSystemCpuSample = (cpus: os.CpuInfo[]): SystemCpuSample => {
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    for (const type in cpu.times) {
      total += (cpu.times as Record<string, number>)[type] || 0
    }
    idle += cpu.times.idle
  }
  return { idle, total }
}

/**
 * Returns the effective CPU core count, respecting Linux cgroup v1/v2 CPU quotas
 * when running inside a container.
 */
const readEffectiveCpuCount = (
  hostCpuCount: number,
  platform: NodeJS.Platform,
  readFile: (filePath: string) => string | null,
): { count: number, isContainerLimited: boolean } => {
  const safeHost = Math.max(1, hostCpuCount)
  if (platform !== 'linux') return { count: safeHost, isContainerLimited: false }

  // cgroup v2: "<quota> <period>"
  const v2Max = readFile('/sys/fs/cgroup/cpu.max')
  if (v2Max) {
    const [quotaStr, periodStr] = v2Max.trim().split(/\s+/)
    const quota = parsePositiveInt(quotaStr)
    const period = parsePositiveInt(periodStr)
    if (quota && period) {
      const limit = quota / period
      if (limit < safeHost) {
        return { count: Math.max(0.01, limit), isContainerLimited: true }
      }
    }
  }

  // cgroup v1
  const v1Quota = parsePositiveInt(readFile('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'))
  const v1Period = parsePositiveInt(readFile('/sys/fs/cgroup/cpu/cpu.cfs_period_us'))
  if (v1Quota && v1Period) {
    const limit = v1Quota / v1Period
    if (limit < safeHost) {
      return { count: Math.max(0.01, limit), isContainerLimited: true }
    }
  }

  return { count: safeHost, isContainerLimited: false }
}

/**
 * Reads container cumulative CPU usage in microseconds (cgroup v2 / v1).
 */
const readCgroupCpuUsageUs = (readFile: (filePath: string) => string | null): number | null => {
  const v2Stat = readFile('/sys/fs/cgroup/cpu.stat')
  if (v2Stat) {
    const m = v2Stat.match(/^usage_usec\s+(\d+)/m)
    if (m) return Number(m[1])
  }

  const v1UsageNs = parsePositiveInt(readFile('/sys/fs/cgroup/cpuacct/cpuacct.usage'))
  if (v1UsageNs !== null) {
    return v1UsageNs / 1000
  }

  return null
}

/**
 * Reads memory statistics across Windows, macOS, Linux hosts, and Docker/K8s containers.
 * - On Linux containers with cgroup v1/v2 memory limits, uses the container's limit & usage.
 * - On Linux hosts, prefers `/proc/meminfo` `MemAvailable` over `os.freemem()`.
 */
export const getMemoryStats = (deps: MemoryStatsDeps = {}): MemoryStatsResult => {
  const hostTotal = (deps.totalmem ?? os.totalmem)()
  const hostFree = (deps.freemem ?? os.freemem)()
  const processRss = (deps.rss ?? (() => process.memoryUsage().rss))()
  const platform = deps.platform ?? process.platform
  const readFile = deps.readFile ?? defaultReadFile

  let totalMemory = hostTotal
  let freeMemory = hostFree

  if (platform === 'linux') {
    // 1. Check cgroup v2 memory limit
    const v2Max = parsePositiveInt(readFile('/sys/fs/cgroup/memory.max'))
    const v2Cur = parsePositiveInt(readFile('/sys/fs/cgroup/memory.current'))
    if (v2Max !== null && v2Max < hostTotal && v2Cur !== null) {
      let used = v2Cur
      const v2Stat = readFile('/sys/fs/cgroup/memory.stat')
      const inactiveMatch = v2Stat?.match(/^inactive_file\s+(\d+)/m)
      if (inactiveMatch) {
        used = Math.max(0, used - Number(inactiveMatch[1]))
      }
      totalMemory = v2Max
      freeMemory = Math.max(0, v2Max - Math.min(v2Max, used))
    } else {
      // 2. Check cgroup v1 memory limit
      const v1Limit = parsePositiveInt(readFile('/sys/fs/cgroup/memory/memory.limit_in_bytes'))
      const v1Usage = parsePositiveInt(readFile('/sys/fs/cgroup/memory/memory.usage_in_bytes'))
      if (v1Limit !== null && v1Limit < hostTotal && v1Usage !== null) {
        let used = v1Usage
        const v1Stat = readFile('/sys/fs/cgroup/memory/memory.stat')
        const inactiveMatch = v1Stat?.match(/^total_inactive_file\s+(\d+)/m)
        if (inactiveMatch) {
          used = Math.max(0, used - Number(inactiveMatch[1]))
        }
        totalMemory = v1Limit
        freeMemory = Math.max(0, v1Limit - Math.min(v1Limit, used))
      } else {
        // 3. Linux host: prefer MemAvailable from /proc/meminfo
        const meminfo = readFile('/proc/meminfo')
        const availMatch = meminfo?.match(/^MemAvailable:\s+(\d+)\s+kB/m)
        if (availMatch) {
          freeMemory = Math.min(hostTotal, Number(availMatch[1]) * 1024)
        }
      }
    }
  }

  const safeTotal = Math.max(1, totalMemory)
  const systemMemoryUsage = clampPercentage(((safeTotal - freeMemory) / safeTotal) * 100).toFixed(2)
  const processMemoryUsage = clampPercentage((processRss / safeTotal) * 100).toFixed(2)

  return {
    totalMemory,
    freeMemory,
    processRss,
    systemMemoryUsage,
    processMemoryUsage,
  }
}

/**
 * Creates a CPU usage sampler using a monotonic clock and a minimum sampling
 * interval so concurrent `/api/status` requests share a stable measurement window.
 * Automatically respects Linux cgroup v1/v2 CPU quotas inside containers.
 */
export const createCpuMonitor = (deps: CpuMonitorDeps = {}) => {
  const getCpus = deps.cpus ?? os.cpus
  const getProcCpu = deps.cpuUsage ?? process.cpuUsage
  const getHrtimeNs = deps.hrtimeNs ?? process.hrtime.bigint
  const minIntervalMs = deps.minIntervalMs ?? 1000
  const platform = deps.platform ?? process.platform
  const readFile = deps.readFile ?? defaultReadFile

  let lastSystemSample: SystemCpuSample = readSystemCpuSample(getCpus())
  let lastCgroupCpuUs: number | null = platform === 'linux' ? readCgroupCpuUsageUs(readFile) : null
  let lastProcessSample: ProcessCpuSample = {
    cpu: getProcCpu(),
    timeNs: getHrtimeNs(),
  }
  let cachedResult: CpuSampleResult | null = null

  const sample = (): CpuSampleResult => {
    const nowNs = getHrtimeNs()
    const elapsedMs = Number(nowNs - lastProcessSample.timeNs) / 1e6

    if (cachedResult !== null && elapsedMs < minIntervalMs) {
      return cachedResult
    }

    const cpus = getCpus()
    const currentSystem = readSystemCpuSample(cpus)
    const currentCpu = getProcCpu()
    const { count: effectiveCpuCount, isContainerLimited } = readEffectiveCpuCount(cpus.length, platform, readFile)

    const deltaTimeUs = Number(nowNs - lastProcessSample.timeNs) / 1000

    let systemPct = cachedResult?.cpuUsage ?? '0.00'
    const currentCgroupCpuUs = isContainerLimited ? readCgroupCpuUsageUs(readFile) : null
    if (isContainerLimited && currentCgroupCpuUs !== null && lastCgroupCpuUs !== null) {
      const deltaCgroupUs = currentCgroupCpuUs - lastCgroupCpuUs
      if (deltaTimeUs > 0 && deltaCgroupUs >= 0) {
        systemPct = clampPercentage((deltaCgroupUs / deltaTimeUs / effectiveCpuCount) * 100).toFixed(2)
      }
    } else {
      const deltaIdle = currentSystem.idle - lastSystemSample.idle
      const deltaTotal = currentSystem.total - lastSystemSample.total
      if (deltaTotal > 0) {
        systemPct = clampPercentage(100 * (1 - deltaIdle / deltaTotal)).toFixed(2)
      }
    }

    const deltaCpuUs = (currentCpu.user - lastProcessSample.cpu.user) +
      (currentCpu.system - lastProcessSample.cpu.system)
    const processPct = deltaTimeUs > 0
      ? clampPercentage((deltaCpuUs / deltaTimeUs / effectiveCpuCount) * 100).toFixed(2)
      : (cachedResult?.processCpuUsage ?? '0.00')

    lastSystemSample = currentSystem
    lastCgroupCpuUs = currentCgroupCpuUs
    lastProcessSample = { cpu: currentCpu, timeNs: nowNs }
    cachedResult = {
      cpuUsage: systemPct,
      processCpuUsage: processPct,
    }
    return cachedResult
  }

  return { sample }
}
