#include "mvcc_lsm/types.h"

namespace mvcc_lsm {

Sequence Db::Put(const std::string& key, const std::string& value) {
  versions_[key][++last_] = value;
  return last_;
}

std::optional<std::string> Db::Get(const std::string& key, Sequence at) const {
  const auto history = versions_.find(key);
  if (history == versions_.end()) return std::nullopt;
  auto next = history->second.upper_bound(at);
  if (next == history->second.begin()) return std::nullopt;
  return std::prev(next)->second;
}

Sequence Db::TakeSnapshot() {
  snapshots_.Hold(last_);
  return last_;
}

void Db::ReleaseSnapshot(Sequence at) { snapshots_.Release(at); }

std::size_t Db::Compact() {
  const Sequence oldest = snapshots_.OldestOr(last_);
  std::size_t dropped = 0;
  for (auto& [key, history] : versions_) {
    // The newest version at or below the oldest snapshot is still read.
    auto keep = history.upper_bound(oldest);
    if (keep == history.begin()) continue;
    --keep;
    dropped += static_cast<std::size_t>(std::distance(history.begin(), keep));
    history.erase(history.begin(), keep);
  }
  return dropped;
}

}  // namespace mvcc_lsm
