#include "mvcc_lsm/types.h"

namespace mvcc_lsm {

void SnapshotContext::Hold(Sequence at) { held_.insert(at); }

void SnapshotContext::Release(Sequence at) {
  const auto found = held_.find(at);
  if (found != held_.end()) held_.erase(found);
}

Sequence SnapshotContext::OldestOr(Sequence fallback) const {
  return held_.empty() ? fallback : *held_.begin();
}

}  // namespace mvcc_lsm
