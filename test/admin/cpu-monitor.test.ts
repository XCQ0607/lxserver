import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type os from 'node:os'
import { createCpuMonitor, getMemoryStats } from '../../src/utils/cpuMonitor'

const makeCpus = (count: number, user: number, sys: number, idle: number): os.CpuInfo[] =>
  Array.from({ length: count }, () => ({
    model: 'Mock CPU',
    speed: 3800,
    times: { user, nice: 0, sys, idle, irq: 0 },
  }))

const mockFiles = (files: Record<string, string>) => (p: string) => files[p] ?? null

describe('createCpuMonitor', () => {
  it('computes accurate first sample from initialization baseline', () => {
    let timeNs = 1_000_000_000n
    let cpus = makeCpus(4, 1000, 500, 8500)
    let procCpu = { user: 100_000, system: 50_000 }

    const monitor = createCpuMonitor({
      cpus: () => cpus,
      cpuUsage: () => procCpu,
      hrtimeNs: () => timeNs,
      minIntervalMs: 1000,
      platform: 'win32',
    })

    // Advance 2 seconds: system used 1000 / 10000 = 10%, process used 200ms on 4 cores = 2.5%
    timeNs += 2_000_000_000n
    cpus = makeCpus(4, 1800, 700, 17500)
    procCpu = { user: 250_000, system: 100_000 }

    const res = monitor.sample()
    assert.equal(res.cpuUsage, '10.00')
    assert.equal(res.processCpuUsage, '2.50')
  })

  it('returns cached sample within minIntervalMs without breaking the measurement window', () => {
    let timeNs = 0n
    let cpus = makeCpus(16, 1000, 0, 9000)
    let procCpu = { user: 0, system: 0 }

    const monitor = createCpuMonitor({
      cpus: () => cpus,
      cpuUsage: () => procCpu,
      hrtimeNs: () => timeNs,
      minIntervalMs: 1000,
      platform: 'win32',
    })

    timeNs = 1_000_000_000n
    cpus = makeCpus(16, 1500, 0, 9500)
    procCpu = { user: 160_000, system: 0 }
    const first = monitor.sample()
    assert.equal(first.cpuUsage, '50.00')
    assert.equal(first.processCpuUsage, '1.00')

    timeNs = 1_010_000_000n
    cpus = makeCpus(16, 9999, 0, 9500)
    procCpu = { user: 999_999, system: 0 }
    const concurrent = monitor.sample()
    assert.deepEqual(concurrent, first)

    timeNs = 2_000_000_000n
    cpus = makeCpus(16, 1750, 0, 10250)
    procCpu = { user: 480_000, system: 0 }
    const next = monitor.sample()
    assert.equal(next.cpuUsage, '25.00')
    assert.equal(next.processCpuUsage, '2.00')
  })

  it('guards against zero/negative deltas and clamps to [0, 100]', () => {
    let timeNs = 1_000_000_000n
    const cpus = makeCpus(2, 100, 0, 900)
    let procCpu = { user: 0, system: 0 }

    const monitor = createCpuMonitor({
      cpus: () => cpus,
      cpuUsage: () => procCpu,
      hrtimeNs: () => timeNs,
      minIntervalMs: 1000,
      platform: 'darwin',
    })

    const zero = monitor.sample()
    assert.equal(zero.cpuUsage, '0.00')
    assert.equal(zero.processCpuUsage, '0.00')

    timeNs = 2_000_000_000n
    procCpu = { user: 10_000_000, system: 0 }
    const clamped = monitor.sample()
    assert.equal(clamped.processCpuUsage, '100.00')
  })

  it('respects cgroup v2 CPU quota and container usage in Docker on Linux', () => {
    let timeNs = 0n
    let cgroupUsageUs = 1_000_000
    let procCpu = { user: 0, system: 0 }
    const cpus = makeCpus(32, 1000, 0, 9000)

    const monitor = createCpuMonitor({
      cpus: () => cpus,
      cpuUsage: () => procCpu,
      hrtimeNs: () => timeNs,
      minIntervalMs: 1000,
      platform: 'linux',
      readFile: (p) => {
        if (p === '/sys/fs/cgroup/cpu.max') return '200000 100000\n' // 2 cores quota
        if (p === '/sys/fs/cgroup/cpu.stat') return `usage_usec ${cgroupUsageUs}\n`
        return null
      },
    })

    // 1 second elapsed; container used 1.0s (50% of 2 cores), node process used 0.5s (25% of 2 cores)
    timeNs = 1_000_000_000n
    cgroupUsageUs = 2_000_000
    procCpu = { user: 500_000, system: 0 }

    const res = monitor.sample()
    assert.equal(res.cpuUsage, '50.00')
    assert.equal(res.processCpuUsage, '25.00')
  })

  it('respects cgroup v1 CPU quota and cpuacct.usage in older Docker on Linux', () => {
    let timeNs = 0n
    let cpuacctNs = 1_000_000_000
    let procCpu = { user: 0, system: 0 }
    const cpus = makeCpus(16, 1000, 0, 9000)

    const monitor = createCpuMonitor({
      cpus: () => cpus,
      cpuUsage: () => procCpu,
      hrtimeNs: () => timeNs,
      minIntervalMs: 1000,
      platform: 'linux',
      readFile: (p) => {
        if (p === '/sys/fs/cgroup/cpu/cpu.cfs_quota_us') return '100000\n' // 1 core quota
        if (p === '/sys/fs/cgroup/cpu/cpu.cfs_period_us') return '100000\n'
        if (p === '/sys/fs/cgroup/cpuacct/cpuacct.usage') return `${cpuacctNs}\n`
        return null
      },
    })

    timeNs = 1_000_000_000n
    cpuacctNs = 1_300_000_000 // +300ms on 1 core = 30.00%
    procCpu = { user: 200_000, system: 50_000 } // +250ms on 1 core = 25.00%

    const res = monitor.sample()
    assert.equal(res.cpuUsage, '30.00')
    assert.equal(res.processCpuUsage, '25.00')
  })
})

describe('getMemoryStats', () => {
  it('uses cgroup v2 memory limit and subtracts inactive_file cache', () => {
    const hostTotal = 64 * 1024 * 1024 * 1024 // 64 GB
    const limit = 1000 * 1024 * 1024 // 1000 MB
    const current = 600 * 1024 * 1024 // 600 MB
    const inactiveFile = 100 * 1024 * 1024 // 100 MB cache => 500 MB active
    const rss = 250 * 1024 * 1024 // 250 MB

    const res = getMemoryStats({
      totalmem: () => hostTotal,
      freemem: () => 32 * 1024 * 1024 * 1024,
      rss: () => rss,
      platform: 'linux',
      readFile: mockFiles({
        '/sys/fs/cgroup/memory.max': `${limit}\n`,
        '/sys/fs/cgroup/memory.current': `${current}\n`,
        '/sys/fs/cgroup/memory.stat': `anon 400000000\ninactive_file ${inactiveFile}\n`,
      }),
    })

    assert.equal(res.totalMemory, limit)
    assert.equal(res.freeMemory, 500 * 1024 * 1024)
    assert.equal(res.systemMemoryUsage, '50.00')
    assert.equal(res.processMemoryUsage, '25.00')
  })

  it('uses /proc/meminfo MemAvailable on Linux hosts without container limits', () => {
    const hostTotal = 16 * 1024 * 1024 * 1024 // 16 GB
    const memAvailKb = 12 * 1024 * 1024 // 12 GB
    const rss = 512 * 1024 * 1024 // 512 MB

    const res = getMemoryStats({
      totalmem: () => hostTotal,
      freemem: () => 1 * 1024 * 1024 * 1024, // only 1 GB strictly free
      rss: () => rss,
      platform: 'linux',
      readFile: mockFiles({
        '/sys/fs/cgroup/memory.max': 'max\n',
        '/proc/meminfo': `MemTotal:       16777216 kB\nMemFree:         1048576 kB\nMemAvailable:   ${memAvailKb} kB\n`,
      }),
    })

    assert.equal(res.totalMemory, hostTotal)
    assert.equal(res.freeMemory, memAvailKb * 1024)
    assert.equal(res.systemMemoryUsage, '25.00')
    assert.equal(res.processMemoryUsage, '3.13')
  })

  it('uses os.totalmem and os.freemem on Windows/macOS', () => {
    const res = getMemoryStats({
      totalmem: () => 1000,
      freemem: () => 250,
      rss: () => 100,
      platform: 'darwin',
    })

    assert.equal(res.totalMemory, 1000)
    assert.equal(res.freeMemory, 250)
    assert.equal(res.systemMemoryUsage, '75.00')
    assert.equal(res.processMemoryUsage, '10.00')
  })
})
