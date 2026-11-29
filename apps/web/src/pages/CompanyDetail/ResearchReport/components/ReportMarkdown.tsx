import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** No raw-HTML plugin: user content becomes React nodes, never executable HTML. */
export function ReportMarkdown({ content }: { content: string }) {
  return (
    <div className="research-report-markdown">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml>
        {content}
      </Markdown>
    </div>
  );
}
