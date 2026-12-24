import { PageSkeleton, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <PageSkeleton crumbs={["Hosting", "Applications", "Add"]} title="Add an app" sub>
      <SkeletonTable rows={5} cols={2} />
    </PageSkeleton>
  );
}
