import SidebarMenu from "./SidebarMenu.jsx";

export default function ProjectContextMenu({
  left,
  onClose,
  onCopyPath,
  onOpenFolder,
  onRemove,
  top,
}) {
  return (
    <SidebarMenu
      label="Project options"
      left={left}
      top={top}
      onClose={onClose}
      items={[
        { label: "Open folder", run: onOpenFolder },
        { label: "Copy path", run: onCopyPath },
        { label: "Remove from list", danger: true, run: onRemove },
      ]}
    />
  );
}
