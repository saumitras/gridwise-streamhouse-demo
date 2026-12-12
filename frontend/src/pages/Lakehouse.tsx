import { Card } from "../components/ui";
import { LakehouseView } from "../components/Lakehouse";

export default function Lakehouse() {
  return (
    <Card title="Tableflow history" sub="Flink snapshot queries over the Iceberg tables Tableflow keeps for each topic; the same numbers recalibrate live scoring">
      <LakehouseView />
    </Card>
  );
}
