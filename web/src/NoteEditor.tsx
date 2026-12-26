import { EditorialEditor, type EditorialEditorProps } from "@/editor/EditorialEditor";
import { createCardLivePreviewExtension } from "@/review/cm6CardLivePreview";

const cardExtensions = [createCardLivePreviewExtension()];

export default function NoteEditor(props: Omit<EditorialEditorProps, "extraCmExtensions">) {
  return <EditorialEditor {...props} extraCmExtensions={cardExtensions} />;
}
