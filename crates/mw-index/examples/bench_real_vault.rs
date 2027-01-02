use mw_core::SearchQuery;
use mw_index::VaultIndex;
use std::path::PathBuf;
use std::time::Instant;

fn main() {
    let vault_path = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .expect("usage: bench_real_vault <vault_root>");

    let t0 = Instant::now();
    let mut index = VaultIndex::open_in_memory().expect("open in-memory index");
    let stats = index.index_vault(&vault_path).expect("index vault");
    let wall_ms = t0.elapsed().as_secs_f64() * 1000.0;

    println!("=== Real Vault Read-Only Benchmark ===");
    println!("Vault root: {}", stats.vault_root);
    println!(
        "Files: total={}, md={}, knowledge={} (reviewed={}), check={}, what_i_own={}, book={}",
        stats.total_files,
        stats.markdown_files,
        stats.knowledge_files,
        stats.reviewed_knowledge_files,
        stats.check_files,
        stats.what_i_own_files,
        stats.book_files
    );
    println!("Cold full index: {:.2} ms (reported {} ms)", wall_ms, stats.index_duration_ms);

    let t_warm = Instant::now();
    let warm_stats = index.index_vault(&vault_path).expect("warm sync vault");
    println!(
        "Warm incremental startup sync (0 changed of {} md): {:.2} ms (reported {} ms)",
        warm_stats.markdown_files,
        t_warm.elapsed().as_secs_f64() * 1000.0,
        warm_stats.index_duration_ms
    );

    let queries = [
        ("微", vec![]),
        ("积分", vec![]),
        ("极限与连续", vec![]),
        ("神经网络", vec![]),
        ("Dropout", vec![]),
        ("数据探索", vec!["human_reviewed".to_string()]),
        ("", vec!["human_reviewed".to_string(), "tags".to_string()]),
        ("音标", vec![]),
        ("矩阵", vec![]),
        ("梯度", vec![]),
    ];

    let mut latencies_ms = Vec::new();
    for _round in 0..5 {
        for (text, props) in &queries {
            let qs = Instant::now();
            let hits = index
                .search(&SearchQuery {
                    text: (*text).to_string(),
                    properties: props.clone(),
                    folder_scope: None,
                    limit: Some(30),
                    sort_by: Some("relevance".to_string()),
                    ..Default::default()
                })
                .expect("search");
            let dt = qs.elapsed().as_secs_f64() * 1000.0;
            latencies_ms.push(dt);
            if _round == 0 {
                println!(
                    "  query={:?} props={:?} -> {} hits in {:.3} ms (top: {})",
                    text,
                    props,
                    hits.len(),
                    dt,
                    hits.first().map(|h| h.path.as_str()).unwrap_or("-")
                );
            }
        }
    }
    latencies_ms.sort_by(|a, b| a.total_cmp(b));
    let p50 = latencies_ms[latencies_ms.len() / 2];
    let p95 = latencies_ms[(latencies_ms.len() * 95) / 100];
    let p99 = latencies_ms[(latencies_ms.len() * 99) / 100];
    println!(
        "Search latency (50 queries): P50={:.3} ms, P95={:.3} ms, P99={:.3} ms, max={:.3} ms",
        p50,
        p95,
        p99,
        latencies_ms.last().copied().unwrap_or(0.0)
    );
}
