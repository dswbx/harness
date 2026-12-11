import {
   AppWindow,
   ArrowLeftRight,
   type LucideIcon,
   MousePointer2,
   MousePointerClick,
   Move,
   Palette,
   Pencil,
   TextSelect,
   Trash2,
} from "lucide-react";

/** The icon of a voice action by its kind (`panel.switch`, `el.move`); a pointer click for others. */
export function voiceActionIcon(kind: string | null | undefined): LucideIcon {
   switch (kind) {
      case "panel.switch":
         return ArrowLeftRight;
      case "text.select":
         return TextSelect;
      case "el.move":
         return Move;
      case "el.edit":
         return Pencil;
      case "el.color":
         return Palette;
      case "el.delete":
         return Trash2;
      case "el.hover":
         return MousePointer2;
      default:
         return kind?.startsWith("panel.") ? AppWindow : MousePointerClick;
   }
}
