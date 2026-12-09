import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

export function ReportTable({ title, rows, columns, labelKey = "label" }) {
  return <div className="report-table-wrap" tabIndex={0} aria-label={`${title} table scroll region`}>
    <table className="report-table">
      <caption>{title}</caption>
      <thead><tr><th scope="col">Period or category</th>{columns.map((column) => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={`${row[labelKey]}-${index}`}><th scope="row">{row[labelKey]}</th>
        {columns.map((column) => <td key={column.key}>{column.format ? column.format(row[column.key]) : row[column.key] ?? "Unavailable"}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

const colors = ["var(--chart-a)", "var(--chart-b)", "var(--chart-c)", "var(--chart-d)", "var(--chart-e)"];
const tipStyle = { backgroundColor: "var(--surface)", borderColor: "var(--line)", color: "var(--ink)" };
const legend = <Legend wrapperStyle={{ color: "var(--ink)" }} />;

export default function ReportChart({ title, rows, columns, type = "bar", labelKey = "label", note, tableRows = rows }) {
  const available = rows.some((row) => columns.some(({ key }) => row[key] != null));
  const tooltip = <Tooltip contentStyle={tipStyle} itemStyle={{ color: "var(--ink)" }} formatter={(value, name, entry) => {
    const column = columns.find((item) => item.key === entry.dataKey) ?? columns[0];
    return [column.format ? column.format(value) : value, type === "pie" ? name : column.label];
  }} />;
  const axes = <>
    <CartesianGrid vertical={false} stroke="var(--line)" />
    <XAxis dataKey={labelKey} tick={{ fill: "var(--muted)", fontSize: 11 }} minTickGap={26} />
    <YAxis tick={{ fill: "var(--muted)", fontSize: 11 }} width={54} tickFormatter={(value) => columns[0].axis?.(value) ?? value} />
    {tooltip}{columns.length > 1 && legend}
  </>;
  return <figure className="content-card report-chart" aria-label={title}>
    <figcaption><h3>{title}</h3>{note && <p>{note}</p>}</figcaption>
    {available ? <div className="report-chart-plot">
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 420, height: 235 }}>
        {type === "pie" ? <PieChart accessibilityLayer>
          <Pie data={rows} dataKey={columns[0].key} nameKey={labelKey} innerRadius="57%" outerRadius="82%" isAnimationActive={false}>
            {rows.map((row, index) => <Cell key={`${row[labelKey]}-${index}`} fill={colors[index % colors.length]} />)}
          </Pie>{tooltip}
        </PieChart> : type === "line" ? <LineChart data={rows} accessibilityLayer margin={{ right: 16 }}>
          {axes}{columns.map((column, index) => <Line key={column.key} dataKey={column.key} name={column.label}
            stroke={colors[index % colors.length]} strokeWidth={2} dot={rows.length < 32} isAnimationActive={false} />)}
        </LineChart> : <BarChart data={rows} accessibilityLayer margin={{ right: 16 }}>
          {axes}{columns.map((column, index) => <Bar key={column.key} dataKey={column.key} name={column.label}
            stackId={type === "stack" ? "period" : undefined} fill={colors[index % colors.length]} isAnimationActive={false} />)}
        </BarChart>}
      </ResponsiveContainer>
    </div> : <p>No observations available for this chart.</p>}
    {!!tableRows.length && <details><summary>View data table</summary>
      <ReportTable title={title} rows={tableRows} columns={columns} labelKey={labelKey} />
    </details>}
  </figure>;
}
