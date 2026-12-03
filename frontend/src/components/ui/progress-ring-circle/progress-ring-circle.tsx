"use client";

import type { ComponentProps } from "react";

import { DotMatrix } from "../dot-matrix/dot-matrix";

type ProgressRingCircleProps = Omit<ComponentProps<typeof DotMatrix>, "pattern" | "lattice">;

export function ProgressRingCircle({ look, ...props }: ProgressRingCircleProps) {
  return (
    <DotMatrix
      pattern="progressRing"
      lattice="circle"
      color="var(--chart-1)"
      value={0.7}
      look={{ dot: "star", ...look }}
      {...props}
    />
  );
}
