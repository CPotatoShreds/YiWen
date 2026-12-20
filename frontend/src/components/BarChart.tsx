interface BarDatum { label: string; value: number }

export default function BarChart({ data }: { data: BarDatum[] }) {
  const max = Math.max(...data.map((d) => d.value), 0);
  if (!max) return <p className="empty">近七日无请求</p>;
  return (
    <div className="bar-chart" role="list" aria-label="近七日请求量">
      {data.map(({ label, value }) => (
        <div key={label} role="listitem">
          <span>{label}</span>
          <i style={{ height: (value / max) * 150 }} aria-hidden="true" />
          <b>{value}</b>
        </div>
      ))}
    </div>
  );
}
