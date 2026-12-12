import {
   AlignCenterHorizontal,
   AlignCenterVertical,
   AlignEndHorizontal,
   AlignEndVertical,
   AlignHorizontalSpaceBetween,
   AlignStartHorizontal,
   AlignStartVertical,
   AlignVerticalSpaceBetween,
} from "lucide-react";
import type { Arrange } from "../doc/arrange";

/** One align or distribute action, as the style panel and the element menu show it. */
export type ArrangeAction = {
   id: string;
   label: string;
   icon: typeof AlignStartVertical;
   how: Arrange;
};

export const ALIGN_ACTIONS: ArrangeAction[] = [
   { id: "align-left", label: "Align left", icon: AlignStartVertical, how: { align: "left" } },
   {
      id: "align-center",
      label: "Align center",
      icon: AlignCenterVertical,
      how: { align: "center" },
   },
   { id: "align-right", label: "Align right", icon: AlignEndVertical, how: { align: "right" } },
   { id: "align-top", label: "Align top", icon: AlignStartHorizontal, how: { align: "top" } },
   {
      id: "align-middle",
      label: "Align middle",
      icon: AlignCenterHorizontal,
      how: { align: "middle" },
   },
   {
      id: "align-bottom",
      label: "Align bottom",
      icon: AlignEndHorizontal,
      how: { align: "bottom" },
   },
];

export const DISTRIBUTE_ACTIONS: ArrangeAction[] = [
   {
      id: "distribute-x",
      label: "Distribute horizontally",
      icon: AlignHorizontalSpaceBetween,
      how: { distribute: "x" },
   },
   {
      id: "distribute-y",
      label: "Distribute vertically",
      icon: AlignVerticalSpaceBetween,
      how: { distribute: "y" },
   },
];
