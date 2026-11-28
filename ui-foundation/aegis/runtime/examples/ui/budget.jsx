// Reads the Host's total, lets the user split it, and writes the split back to the Host.
const COLORS = ['#2f6fde', '#e8590c', '#2b8a3e', '#ae3ec9'];

function App() {
  const zh = lp.environment.locale.startsWith('zh');
  const inputs = useHostState();
  const total = Number(inputs.total) || 0;
  const names = zh ? ['房租', '餐饮', '交通', '储蓄'] : ['Rent', 'Food', 'Transport', 'Savings'];
  const [shares, setShares] = useState(() => (Array.isArray(inputs.allocation) && inputs.allocation.length === 4 ? inputs.allocation : [40, 25, 10, 25]));
  const [saved, setSaved] = useState('');
  const sum = shares.reduce((a, b) => a + b, 0) || 1;
  const amounts = shares.map(share => Math.round((share / sum) * total));

  const change = (index, value) => { setShares(shares.map((share, at) => (at === index ? value : share))); setSaved(''); };
  const save = async () => {
    try {
      await lp.setOutput('allocation', shares);
      setSaved(zh ? '已保存' : 'Saved');
      lp.report('allocation_saved', { shares });
    } catch (error) {
      setSaved(zh ? `保存失败：${error.code}` : `Not saved: ${error.code}`);
    }
  };
  const book = async () => {
    const outcome = await lp.invoke('budget.apply', { amounts });
    setSaved(outcome.status === 'succeeded' ? (zh ? '预算已生效' : 'Budget applied') : (zh ? '已取消' : 'Cancelled'));
  };

  return (
    <Column gap={12}>
      <Row justify="between">
        <Text variant="title">{zh ? '月预算' : 'Monthly budget'}</Text>
        <Stat label={zh ? '总额' : 'Total'} value={total.toLocaleString()} />
      </Row>
      <Row align="start" gap={16} wrap>
        <PieChart donut width={200} height={200} data={names.map((label, index) => ({ label, value: shares[index], color: COLORS[index] }))} />
        <Column gap={8} grow style={{ minWidth: 200 }}>
          {names.map((label, index) => (
            <Slider key={label} label={label} min={0} max={100} value={shares[index]} onChange={value => change(index, value)} format={() => amounts[index].toLocaleString()} />
          ))}
        </Column>
      </Row>
      <Row>
        <Button variant="primary" onClick={save}>{zh ? '保存分配' : 'Save split'}</Button>
        <Button onClick={book}>{zh ? '应用到账户' : 'Apply to account'}</Button>
        <Text variant="caption">{saved}</Text>
      </Row>
    </Column>
  );
}
