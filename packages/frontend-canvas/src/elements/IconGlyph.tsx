import type { IconName } from "lucide-react/dynamic";
import { isIconName, useIconLib } from "./iconLib";

/**
 * A Lucide icon by its kebab-case `name` in a square of `size` px, `stroke` as the stroke width in
 * the icon's 24-unit grid. Nothing while the library loads; a name Lucide does not have (a newer or
 * hand-edited board) is a dashed box with the name.
 */
export function IconGlyph({
   name,
   size,
   color,
   stroke,
}: {
   name: string;
   size: number;
   color: string;
   stroke: number;
}) {
   const lib = useIconLib();
   if (!lib) return null;
   if (!isIconName(name))
      return (
         <div
            className="flex items-center justify-center overflow-hidden rounded-md border border-dashed border-muted-foreground/50 p-0.5 text-center text-[10px] leading-tight break-all text-muted-foreground"
            style={{ width: size, height: size }}
            title={name}
         >
            {name}
         </div>
      );
   return (
      <lib.DynamicIcon
         name={name as IconName}
         size={size}
         color={color}
         strokeWidth={stroke}
         aria-hidden
      />
   );
}
