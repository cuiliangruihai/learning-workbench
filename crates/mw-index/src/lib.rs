pub mod parser;
pub mod store;

pub use mw_core::{
    CheckMetadata, HeadingEntry, MwError, MwResult, NoteRecord, SearchHit, SearchQuery,
    SemanticSection, VaultPath, VaultStats, WikiLinkRef,
};
pub use parser::{heading_slug, parse_markdown_note};
pub use store::VaultIndex;
