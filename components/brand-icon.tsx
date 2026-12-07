import Image from "next/image";
import { cn } from "@/lib/utils";

/** Fixed two-color product mark, independent of the current dashboard theme. */
export function BrandIcon({ className }: { className?: string }) {
  return <Image src="/brand/icon.svg" width={32} height={32} alt="" aria-hidden="true" unoptimized className={cn("size-7 shrink-0 rounded-md", className)} />;
}
