#pragma once

#include <cstdint>
#include <iterator>
#include <map>
#include <optional>
#include <set>
#include <string>

namespace mvcc_lsm {

using Sequence = std::uint64_t;

// The snapshots readers hold; the oldest one limits what may be dropped.
class SnapshotContext {
 public:
  void Hold(Sequence at);
  void Release(Sequence at);
  Sequence OldestOr(Sequence fallback) const;

 private:
  std::multiset<Sequence> held_;
};

class Db {
 public:
  Sequence Put(const std::string& key, const std::string& value);
  std::optional<std::string> Get(const std::string& key, Sequence at) const;
  Sequence TakeSnapshot();
  void ReleaseSnapshot(Sequence at);
  // Drops versions no snapshot can still read; returns how many.
  std::size_t Compact();

 private:
  Sequence last_ = 0;
  SnapshotContext snapshots_;
  std::map<std::string, std::map<Sequence, std::string>> versions_;
};

}  // namespace mvcc_lsm
