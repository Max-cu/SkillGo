import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

function MarkdownContent({ children, className }: { children: string; className: string }) {
  return <div className={`${className} agent-markdown`}><ReactMarkdown
    remarkPlugins={[remarkGfm]}
    components={{
      a: ({ children: linkChildren, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener">{linkChildren}</a>,
    }}
  >{children}</ReactMarkdown></div>;
}

// Leave older answers untouched while a new one streams.
export default memo(MarkdownContent);
