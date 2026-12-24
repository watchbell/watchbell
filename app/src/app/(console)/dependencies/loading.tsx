import { PageSkeleton, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <PageSkeleton crumbs={["DevOps", "Dependencies"]} title="Dependencies" sub>
      <SkeletonTable rows={8} cols={5} />
    </PageSkeleton>
  );
}
