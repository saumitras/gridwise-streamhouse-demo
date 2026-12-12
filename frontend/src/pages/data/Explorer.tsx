import { Card } from "../../components/ui";
import { Icon } from "../../components/Icons";

export default function Explorer() {
  return (
    <div className="max-w-[860px]">
      <Card title="Data explorer" sub="Source records and parsed data, served by the backend at /explorer">
        <div className="flex flex-col gap-4 md:flex-row md:items-start">
          <div className="grid h-14 w-14 flex-none place-items-center rounded-xl bg-teal-50 text-teal"><Icon name="database" size={28} strokeWidth={1.3} /></div>
          <div className="min-w-0 flex-1">
            <p className="m-0 mb-3 text-[13.5px]">
              The Data explorer shows every Kafka topic and reference table behind GridWise: the raw source record next to the parsed fields,
              how each topic flows between producers and consumers, and the reference data the agents use (chargers, error codes, failure modes, checks, parts, people).
            </p>
            <ul className="tight mb-4 text-[13px] text-mute">
              <li>Browse the newest records on any topic, with the schema columns</li>
              <li>Open a record to see the original payload and the parsed view side by side</li>
              <li>See which agents and Flink statements read and write each topic</li>
              <li>Look up reference tables: chargers, knowledge base, checks, parts, people</li>
              <li>Filter rows and preview inspection photos</li>
            </ul>
            <a className="btn primary no-underline" href="/explorer" target="_blank" rel="noopener">
              <Icon name="external" size={14} />Open Data explorer
            </a>
            <span className="ml-3 text-[12px] text-dim">Opens in a new tab</span>
          </div>
        </div>
      </Card>
    </div>
  );
}
