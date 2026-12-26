pub mod parser;
pub mod store;

pub use mw_core::{
    HeadingEntry, MwError, MwResult, NoteRecord, SearchHit, SearchQuery, VaultPath, VaultStats,
    WikiLinkRef,
};
pub use parser::{heading_slug, parse_markdown_note};
pub use store::VaultIndex;
