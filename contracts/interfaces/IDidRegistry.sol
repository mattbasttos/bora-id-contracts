// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

/**
 * @title IDidRegistry
 * @notice Interface do registro de DIDs (RF04, RF05, RNF02, RNF03).
 */
interface IDidRegistry {
    event DidCreated(string did, address indexed controller, bytes32 documentHash);
    event DidUpdated(string did, address indexed controller, bytes32 documentHash, uint256 versionId);
    event DidDeactivated(string did, address indexed controller);

    function createDid(string calldata did, bytes32 documentHash, string calldata docUri) external;

    function updateDid(string calldata did, bytes32 documentHash, string calldata docUri) external;

    function deactivateDid(string calldata did) external;

    function isActive(string calldata did) external view returns (bool);

    function controllerOf(string calldata did) external view returns (address);
}
