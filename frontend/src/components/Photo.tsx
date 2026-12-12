import type { Region } from "../types";

/** An image with bounding boxes drawn over it (coordinates are fractions of the image). */
export function PhotoBoxes({ url, regions, onClick, className }: { url: string; regions?: Region[] | null; onClick?: () => void; className?: string }) {
  return (
    <div className={"photo " + (className || "")}>
      <img src={url} alt="inspection photo" onClick={onClick} />
      {(regions || []).map((b, i) => (
        <div key={i} className="box" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}>
          {b.label && <span>{b.label}</span>}
        </div>
      ))}
    </div>
  );
}
