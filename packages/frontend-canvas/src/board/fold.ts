import { createContext, useContext } from "react";
import type { Fold } from "../doc/geometry";

/**
 * How the React Flow around a node shows collapsed frames: the board folds every collapsed frame's
 * members into its card; the frame overlay shows the members of the frame it opened.
 */
export const FoldContext = createContext<Fold>({ open: null });

export const useFold = () => useContext(FoldContext);
