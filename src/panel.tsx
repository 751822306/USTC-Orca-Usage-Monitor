import {
  atom, Badge, Button, Callout, Card, Heading, Link, Progress, Separator,
  Row, Select, Skeleton, Stack, Text, plugin, read, set, type PanelContext
} from 'orca'
import { INTERVALS, type Meter, type Reading, type Snapshot } from './protocol.ts'
import {
  amount, availabilityLabel, balance, chinaTime, creditPackage, exhaustedBudget, issueText,
  newerRelease, percent, snapshotAge, tone, usable
} from './display.ts'

const snapshot = atom<Snapshot | null>(null)
const busy = atom(false)
const disconnected = atom(false)
const choices = INTERVALS.map(n => ({ value: String(n), label: '每 ' + n + ' 分钟' }))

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

function MeterRow({ item }: { item: Meter }) {
  const used = item.percent
  const school = item.kind === 'window'
  const time = item.until ? (school ? '重置 ' : '到期 ') + chinaTime(item.until) : null
  const availability = availabilityLabel(item)
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" wrap>
        <Row align="center" gap="sm" wrap>
          <Text weight="semibold">{item.label + availability}</Text>
          {time && <Text muted size="xs">{time}</Text>}
        </Row>
        <Text weight="semibold" tone={item.available === false ? 'neutral' : tone(used)}>{percent(used)}</Text>
      </Row>
      {used !== null && (
        <Progress label={item.label + '已用比例' + availability} labelHidden value={Math.min(100, used)} />
      )}
      <Row justify="between" gap="xs" wrap>
        <Text size="sm">{amount(item.used)} / {amount(item.limit)}</Text>
        <Text size="sm" tone={item.available !== false && item.remaining !== null && item.remaining < 0 ? 'danger' : 'neutral'}>
          {item.available === false ? '不可用' : balance(item)}
        </Text>
      </Row>
    </Stack>
  )
}

function Service({ data, school, versions, checkedAt }: {
  data: Reading | null; school: boolean; versions?: Snapshot['versions']; checkedAt: number | null
}) {
  const label = school ? '词元计划' : 'Qoder CN'
  const problem = data?.issue
  const blocked = data?.exceeded || problem === 'blocked'
  const badge = data?.cached ? '上次读数' : blocked ? (school ? '已停用' : '已耗尽')
    : problem ? (problem === 'syncing' ? '同步中' : '待检查')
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
        {!data && <Skeleton lines={3} label={'正在查询' + label} />}
        {problem && (
          <Callout tone={blocked ? 'danger' : 'warning'} icon="warning"
            title={data?.cached ? '等待重试' : problem === 'login' ? '需要登录' : school ? '平台状态' : '客户端状态'}>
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
            <MeterRow item={item} />
          </Stack>
        ))}
        {school && data && (
          <Stack gap="xs">
            {rates && <Text muted size="xs">{rates}</Text>}
            <Text size="xs" muted>平台快照 {data.updatedAt ? chinaTime(data.updatedAt, true) : '未提供'}</Text>
            {age && <Text size="xs" muted>{age}</Text>}
            {versions && (
              <Text size="xs" muted>
                词元工坊 {versions.installed ?? '未识别'} · <Link href="https://tokenworks.ustc.edu.cn/releases/">校方正式版</Link> {versions.latest ?? '待核验'}{newerRelease(versions) ? ' · 可更新' : ''}
              </Text>
            )}
          </Stack>
        )}
        {!school && data && (
          <Stack gap="xs">
            {data.overall != null && (data.meters.length !== 1 || data.meters[0].percent !== data.overall) && (
              <Text size="sm">账号已用 {percent(data.overall)}</Text>
            )}
            {data.expiresAt && !data.meters.some(m => m.kind === 'plan' && m.until === data.expiresAt) && <Text size="xs" muted>套餐到期 {chinaTime(data.expiresAt, true)}</Text>}
            <Text muted size="xs">用量明细可在<Link href="https://qoder.cn/">官网</Link>的 Settings → Usage 查看。</Text>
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
      {!lost && <Service school data={data?.tokenworks ?? null} versions={data?.versions} checkedAt={data?.checkedAt ?? null} />}
      {!lost && <Service school={false} data={data?.qoder ?? null} checkedAt={data?.checkedAt ?? null} />}
      <Stack gap="xs">
        <Select label="自动刷新" options={choices} value={String(data?.interval ?? 1)}
          disabled={!data || lost || loading}
          onChange={value => request(() => plugin.request('usage.interval', { minutes: Number(value) }))} />
        <Text muted size="xs">插件重启后恢复为每分钟刷新。</Text>
      </Stack>
    </Stack>
  )
}
