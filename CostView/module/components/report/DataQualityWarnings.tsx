import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/** 数据质量提示（overfill / 参与率越界 / TCA 整日缺失），文案来自统一报告文档 */
export function DataQualityWarnings({ warnings }: { warnings?: string[] | null }) {
  if (!warnings?.length) return null;
  return (
    <div className="space-y-2">
      <Alert>
        <AlertTitle>数据质量提示</AlertTitle>
        <AlertDescription>
          <ul className="list-disc space-y-1 pl-4">
            {warnings.map((text, index) => (
              <li key={index}>{text}</li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    </div>
  );
}
