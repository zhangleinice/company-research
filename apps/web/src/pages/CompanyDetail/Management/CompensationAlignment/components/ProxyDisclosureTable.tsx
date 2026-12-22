import type { ProxyCell, ProxyTable } from '@company-research/shared';
import {
  cellText,
  headerLabels,
  visibleRows,
  millionColumns,
} from './proxy-presentation.js';
import { Space, Tooltip, Typography } from 'antd';

export function ProxyDisclosureTable({ table }: { table: ProxyTable }) {
  const introduction =
    table.introduction.trim() === table.title ? '' : table.introduction.trim();
  return (
    <Space
      orientation="vertical"
      className="full-width"
      style={{ minWidth: 0 }}
    >
      <Grid
        title={table.title}
        rows={table.rows}
        millions={millionColumns(table)}
      />
      {table.warnings.map((w) => (
        <Typography.Text type="warning" key={w}>
          {w}
        </Typography.Text>
      ))}
      {(introduction || table.notes.length > 0) && (
        <details>
          <summary style={{ cursor: 'pointer' }}>原表附注</summary>
          {introduction && (
            <Typography.Paragraph>{introduction}</Typography.Paragraph>
          )}
          {table.notes.map((note, i) =>
            note.rows ? (
              <Grid title="附注" rows={note.rows} key={i} />
            ) : (
              <Typography.Paragraph key={i}>
                {note.label} {note.text}
              </Typography.Paragraph>
            ),
          )}
        </details>
      )}
    </Space>
  );
}

function originalParts(cell: ProxyCell) {
  return cell.parts.map((part, j) =>
    part.sup ? <sup key={j}>{part.text}</sup> : part.text,
  );
}

function Grid({
  title,
  rows,
  millions = new Set<number>(),
}: {
  title: string;
  rows: ProxyTable['rows'];
  millions?: Set<number>;
}) {
  const visible = visibleRows(rows);
  const labels = headerLabels(visible);
  const pay = title === 'Summary Compensation Table';
  return (
    <div className="proxy-disclosure-scroll" tabIndex={0}>
      <table aria-label={title} className="proxy-disclosure">
        <tbody>
          {visible.map((row, i) => (
            <tr key={i}>
              {row.map((cell) => {
                const Tag = cell.header ? 'th' : 'td';
                const text = cellText(cell);
                const label = labels.get(cell);
                const million = millions.has(cell.column);
                const numeric = /^[\s\d.,%$()*<>—–-]+$/.test(text);
                const annotation =
                  cell.parts.every((p) => p.sup || !p.text.trim()) ||
                  /^(?:\(\d+\))+$/.test(text);
                const leading = cell.column === 0;
                let content: React.ReactNode = originalParts(cell);
                let blank = !text;
                if (label) {
                  const refs = cell.parts.flatMap((p) =>
                    p.sup ? [p.text] : (p.text.match(/\(\d+\)/g) ?? []),
                  );
                  const unit = million
                    ? '（百万美元）'
                    : text.match(/\((?:USD|US\$|\$)\)|%/i)?.[0];
                  blank = !label.zh && !refs.length && !unit;
                  content = blank ? null : (
                    <Tooltip title={label.original}>
                      <span aria-description={label.original}>
                        {label.zh}
                        {refs.length > 0 && <sup>{refs.join('')}</sup>}
                        {unit && <small>{unit}</small>}
                      </span>
                    </Tooltip>
                  );
                } else if (million && !cell.header && text) {
                  const amount = Number(text.replaceAll(',', '')) / 1e6;
                  content = (
                    <Tooltip title={text + ' USD'}>
                      <span aria-description={text + ' USD'}>
                        {amount.toLocaleString('en-US', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 6,
                        })}
                      </span>
                    </Tooltip>
                  );
                } else if (
                  pay &&
                  leading &&
                  !cell.header &&
                  !cell.parts.some((p) => p.sup)
                ) {
                  const [name, ...lines] = text
                    .split(/\n+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  if (
                    name &&
                    /^(?:chief |chairman |(?:former |senior |executive )?vice president|president[ ,])/i.test(
                      lines[0] ?? '',
                    )
                  ) {
                    content = (
                      <>
                        <strong>{name}</strong>
                        <div className="proxy-position">{lines.join(' ')}</div>
                      </>
                    );
                  }
                }
                const kind = blank
                  ? 'blank'
                  : leading
                    ? 'name'
                    : cell.header
                      ? 'heading'
                      : annotation
                        ? 'note'
                        : numeric
                          ? 'number'
                          : 'text';
                return (
                  <Tag
                    key={cell.column}
                    rowSpan={cell.rowSpan}
                    colSpan={cell.colSpan}
                    className={'proxy-' + kind}
                  >
                    {content}
                  </Tag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
