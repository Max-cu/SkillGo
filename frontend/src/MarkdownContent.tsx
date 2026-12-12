import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export default function MarkdownContent({ children, className }: { children: string; className: string }) {
  return <div className={`${className} agent-markdown`}><ReactMarkdown
    remarkPlugins={[remarkGfm]}
    components={{
      a: ({ children: linkChildren, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener">{linkChildren}</a>,
    }}
  >{children}</ReactMarkdown></div>;
}
