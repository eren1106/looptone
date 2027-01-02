/**
 * Lies under an open menu on a touch screen, over everything else: a tap beside the menu closes it, and
 * does nothing to what is there. With a mouse it isn't there.
 */
export function MenuShade({ onPress }: { onPress: () => void }) {
  return <div className="menu-shade" aria-hidden="true" onClick={onPress} />;
}
