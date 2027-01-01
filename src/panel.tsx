import {
  atom, Badge, Button, Callout, Card, Heading, Link, Progress, Separator,
  Row, Select, Skeleton, Stack, Text, plugin, read, set, type PanelContext
} from 'orca'
import { INTERVALS, type DesktopClient, type LaunchResult, type Meter, type Reading, type Snapshot } from './protocol.ts'
import { BUILD } from './build.ts'
import {
  amount, availabilityLabel, balance, chinaTime, creditPackage, exhaustedBudget, issueText,
  newerRelease, percent, snapshotAge, tone, usable
} from './display.ts'

const snapshot = atom<Snapshot | null>(null)
const busy = atom(false)
const disconnected = atom(false)
const choices = INTERVALS.map(n => ({ value: String(n), label: '每 ' + n + ' 分钟' }))

type LaunchState = LaunchResult | 'opening' | 'disconnected' | null
const launchState = { tokenworks: atom<LaunchState>(null), 'qoder-cn': atom<LaunchState>(null) }
const feedback = {
  opening: '正在验证桌面客户端…',
  started: '已发送启动请求，请查看任务栏。',
  busy: '刚刚已请求打开，请稍候。',
  missing: '未找到桌面客户端，请从官网安装后重试。',
  unverified: '无法确认客户端版本或签名。请从开始菜单打开，或从官网修复安装。',
  unsupported: '此环境不支持启动，请在本机开始菜单中打开。',
  failed: '启动失败，请从开始菜单打开并检查系统限制。',
  disconnected: '无法联系插件，请从开始菜单打开，或重启插件后重试。'
}

async function openClient(client: DesktopClient) {
  const state = launchState[client]
  if (read(state) === 'opening') return
  set(state, 'opening')
  try {
    set(state, await plugin.request('usage.launch', client, { timeoutMs: 15_000 }))
  } catch {
    set(state, 'disconnected')
  }
}

function ClientActions({ school }: { school: boolean }) {
  const client = school ? 'tokenworks' : 'qoder-cn'
  const state = read(launchState[client])
  const label = school ? '词元工坊' : 'Qoder CN'
  const website = school ? 'https://tokenworks.ustc.edu.cn/' : 'https://qoder.cn/'
  return (
    <Stack gap="xs">
      <Row align="center" justify="between" gap="xs" wrap>
        <Button variant="outline" size="sm" disabled={state === 'opening'}
          tooltip={'启动本机桌面客户端 · ' + label} onPress={() => openClient(client)}>
          {school ? '打开词元工坊' : '打开 Qoder CN'}
        </Button>
        <Text size="xs"><Link href={website}>{school ? '打开词元工坊网页' : '打开 Qoder CN 网页'}</Link></Text>
      </Row>
      {state && <Text size="sm" tone={state === 'started' || state === 'opening' || state === 'busy'
        ? 'neutral' : 'warning'}>{feedback[state]}</Text>}
    </Stack>
  )
}

function accept(next: Snapshot) {
  set(snapshot, next)
  set(disconnected, false)
}

async function request(load: () => Promise<Snapshot>) {
  if (read(busy)) return
  const before = read(snapshot)
  set(busy, true)
  try {
    const reply = await load()
    const latest = read(snapshot)
    // A worker event can overtake a request, including a sign-out at the same check time.
    if (latest === before || (reply.checkedAt ?? 0) > (latest?.checkedAt ?? 0)) accept(reply)
  } catch {
    const latest = read(snapshot)
    if (latest === before || latest?.refreshing) set(disconnected, true)
  } finally {
    set(busy, false)
  }
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('usage.changed', accept))
  void request(() => plugin.request('usage.get', undefined, { signal: ctx.signal }))
}

function MeterRow({ item, exceeded }: { item: Meter; exceeded?: boolean }) {
  const used = item.percent
  const school = item.kind === 'window'
  const time = item.until ? (school ? '重置 ' : '到期 ') + chinaTime(item.until) : null
  const availability = availabilityLabel(item, exceeded)
  const confirmed = usable(item, exceeded)
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" wrap>
        <Row align="center" gap="sm" wrap>
          <Text weight="semibold">{item.label + availability}</Text>
          {time && <Text muted size="xs">{time}</Text>}
        </Row>
        <Text weight="semibold" tone={confirmed ? tone(used) : 'neutral'}>{percent(used)}</Text>
      </Row>
      {used !== null && (
        <Progress label={item.label + '已用比例' + availability} labelHidden value={Math.min(100, used)} />
      )}
      <Row justify="between" gap="xs" wrap>
        <Text size="sm">{amount(item.used)} / {amount(item.limit)}</Text>
        <Text size="sm" tone={confirmed && item.remaining !== null && item.remaining < 0 ? 'danger' : 'neutral'}>
          {confirmed ? balance(item) : exceeded || item.available === false ? '不可用' : '余额待核验'}
        </Text>
      </Row>
    </Stack>
  )
}

function Service({ data, school, versions, checkedAt, lost }: {
  data: Reading | null; school: boolean; versions?: Snapshot['versions']; checkedAt: number | null; lost: boolean
}) {
  const label = school ? '词元计划' : 'Qoder CN'
  const problem = data?.issue
  const blocked = data?.exceeded || problem === 'blocked'
  const badge = data?.cached ? '上次读数' : blocked ? (school ? '已停用' : '已耗尽')
    : problem === 'authExpired' ? '授权过期' : problem === 'authPending' ? '待就绪'
    : problem === 'authRead' ? '读取失败' : problem === 'forbidden' ? '权限受限'
    : problem ? (problem === 'syncing' || problem === 'olderSnapshot' ? '同步中' : '待检查')
    : school ? '中国科大' : (data?.plan ?? 'Credits')
  const rate = (key: 'rpm' | 'tpm' | 'parallel') => data?.unlimited?.includes(key) ? '不限' : data?.[key] ?? '—'
  const rates = data?.rpm !== undefined ? 'RPM ' + rate('rpm') + ' · TPM ' + rate('tpm') + ' · 并发 ' + rate('parallel') : ''
  const exhausted = school && data && exhaustedBudget(data, checkedAt)
  const extra = !school && data ? creditPackage(data) : undefined
  const planFull = data?.meters.some(m => m.kind === 'plan' && usable(m) && m.remaining !== null && m.remaining <= 0 && (m.limit ?? 0) > 0)
  const age = school && data?.updatedAt ? snapshotAge(data.updatedAt, checkedAt) : ''
  return (
    <Card>
      <Stack gap="sm">
        <Row justify="between" align="center" wrap>
          <Heading level={2}>{label}</Heading>
          {data && <Badge tone={blocked ? 'danger' : problem ? 'warning' : 'neutral'}>{badge}</Badge>}
        </Row>
        <ClientActions school={school} />
        {!data && !lost && <Skeleton lines={3} label={'正在查询' + label} />}
        {problem && (
          <Callout tone={blocked ? 'danger' : 'warning'} icon="warning"
            title={data?.cached ? '等待重试' : problem === 'login' ? (school ? '授权被拒' : '需要登录') : school ? '平台状态' : '客户端状态'}>
            <Text size="sm">{school && problem === 'busy' && data?.retryAt
              ? '学校繁忙或限流，将自动重试。等待期间仍可刷新 Qoder。' : issueText(problem, school)}</Text>
            {data?.cached && data.validAt && <Text size="xs">上次有效查询 {chinaTime(data.validAt, true)} · 以下为缓存</Text>}
            {data?.retryAt && <Text size="xs">下次尝试 {chinaTime(data.retryAt, false, true)}</Text>}
          </Callout>
        )}
        {exhausted && <Text size="sm" tone="danger" weight="semibold">{exhausted.detail}</Text>}
        {!school && data?.exceeded && <Text tone="danger" size="sm">账号可用额度已耗尽</Text>}
        {planFull && extra && extra.remaining !== null && extra.remaining > 0 && (
          <Text size="sm" tone="warning">{'套餐已用完，' + extra.label + '剩余 ' + amount(extra.remaining)}</Text>
        )}
        {data && data.meters.length > 0 && (
          <Text muted size="xs">{school ? '已用 / 预算上限' : '已用 / 总额 · Credits'}</Text>
        )}
        {school && data && !problem && !data.meters.length && <Text size="sm">平台未提供预算窗口，无法判断余额。</Text>}
        {data?.meters.map((item, i) => (
          <Stack gap="sm" key={i}>
            {i > 0 && <Separator />}
            <MeterRow item={item} exceeded={data.exceeded} />
          </Stack>
        ))}
        {school && data && (
          <Stack gap="xs">
            {rates && <Text muted size="xs">{rates}</Text>}
            <Text size="xs" muted>平台快照 {data.updatedAt ? chinaTime(data.updatedAt, true) : '未提供'}</Text>
            {age && <Text size="xs" muted>{age}</Text>}
          </Stack>
        )}
        {school && versions && (
          <Stack gap="xs">
            <Text size="xs" muted>词元工坊 {versions.installed ?? '未识别'} · <Link href="https://tokenworks.ustc.edu.cn/releases/">校方公告</Link> {versions.latest ?? '待核验'}</Text>
            {newerRelease(versions) && <Text size="sm">公告版本较新。请在词元工坊内检查更新，确认 Windows 版是否已推送。</Text>}
          </Stack>
        )}
        {!school && data && (
          <Stack gap="xs">
            {data.overall != null && (data.meters.length !== 1 || data.meters[0].percent !== data.overall) && (
              <Text size="sm">账号已用 {percent(data.overall)}</Text>
            )}
            {data.expiresAt && !data.meters.some(m => m.kind === 'plan') && <Text size="xs" muted>套餐到期 {chinaTime(data.expiresAt, true)}</Text>}
            {data.meters.some(m => m.invalidExpiry) && <Text size="xs" tone="warning">无法识别部分到期时间，请刷新核对相关余额。</Text>}
            <Text muted size="xs">用量明细见官网 Settings → Usage。</Text>
          </Stack>
        )}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const data = read(snapshot)
  const lost = read(disconnected)
  const loading = read(busy) || (!lost && data?.refreshing)
  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="xs" wrap>
        {data?.checkedAt ? (
          <Text muted size="xs">本机查询 {chinaTime(data.checkedAt, false, true)} · 北京时间</Text>
        ) : <Text muted size="xs">{lost ? '查询中断' : '正在读取额度…'}</Text>}
        <Button icon="refresh" variant="outline" size="sm" disabled={loading}
          onPress={() => request(() => plugin.request('usage.refresh'))}>
          {loading ? '刷新中' : '刷新'}
        </Button>
      </Row>
      {lost && <Callout tone="warning" icon="warning">
        <Text>无法连接插件，暂时无法确认额度。请刷新或重启插件。</Text>
      </Callout>}
      <Service school lost={lost} data={lost ? null : data?.tokenworks ?? null} versions={data?.versions} checkedAt={data?.checkedAt ?? null} />
      <Service school={false} lost={lost} data={lost ? null : data?.qoder ?? null} checkedAt={data?.checkedAt ?? null} />
      <Stack gap="xs">
        <Select label="自动刷新" options={choices} value={String(data?.interval ?? 1)}
          disabled={!data || lost || loading}
          onChange={value => request(() => plugin.request('usage.interval', { minutes: Number(value) }))} />
        <Text muted size="xs">插件重启后恢复为每分钟刷新。</Text>
        <Text muted size="xs">{'插件 v' + BUILD}</Text>
      </Stack>
    </Stack>
  )
}
